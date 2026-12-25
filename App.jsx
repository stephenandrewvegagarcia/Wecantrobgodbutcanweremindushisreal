import { useEffect, useState } from 'react';
import './App.css';

const API_BASE =
  import.meta.env?.VITE_API_BASE_URL ||
  (import.meta.env?.DEV ? 'http://localhost:8000' : '');
const SKYFIELD_API_BASE =
  import.meta.env?.VITE_SKYFIELD_API_BASE_URL ||
  (import.meta.env?.DEV ? 'http://localhost:5000' : '');

const HORIZONS_TARGETS = [
  { id: '301', name: 'Moon' },
  { id: '499', name: 'Mars' },
  { id: '599', name: 'Jupiter' }
];

const SURVEYS = [
  { id: 'CDS/P/DSS2/color', name: 'DSS2 Optical Color' },
  { id: 'CDS/P/2MASS/color', name: '2MASS Near-Infrared' },
  { id: 'CDS/P/allWISE/color', name: 'WISE Mid-Infrared' },
  { id: 'CDS/P/GALEXGR6_7/NUV', name: 'GALEX Ultraviolet' }
];

function useLiveData(path, refreshMs = 60_000, baseUrl = API_BASE) {
  const [state, setState] = useState({
    data: null,
    error: null,
    loading: true
  });

  useEffect(() => {
    let active = true;
    let controller;

    const load = async () => {
      controller?.abort();
      controller = new AbortController();
      setState((previous) => ({
        ...previous,
        loading: previous.data === null,
        error: null
      }));

      try {
        const response = await fetch(`${baseUrl}${path}`, {
          signal: controller.signal
        });
        if (!response.ok) {
          throw new Error(`Request failed (${response.status})`);
        }
        const data = await response.json();
        if (active) setState({ data, error: null, loading: false });
      } catch (error) {
        if (active && error.name !== 'AbortError') {
          setState((previous) => ({
            ...previous,
            error: error.message,
            loading: false
          }));
        }
      }
    };

    load();
    const intervalId = window.setInterval(load, refreshMs);
    return () => {
      active = false;
      controller?.abort();
      window.clearInterval(intervalId);
    };
  }, [baseUrl, path, refreshMs]);

  return state;
}

function useRadioTelemetry() {
  const [state, setState] = useState({ packet: null, status: 'connecting' });

  useEffect(() => {
    let active = true;
    let socket;
    let reconnectTimer;

    const connect = () => {
      const wsBase =
        import.meta.env?.VITE_SKYFIELD_WS_URL ||
        (SKYFIELD_API_BASE
          ? SKYFIELD_API_BASE.replace(/^http/, 'ws')
          : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`);
      socket = new WebSocket(`${wsBase.replace(/\/$/, '')}/ws/radio`);
      socket.onopen = () => {
        if (active) {
          setState((previous) => ({ ...previous, status: 'connected' }));
        }
      };
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data);
          if (active && message.type === 'telemetry_packet') {
            setState({ packet: message, status: 'connected' });
          }
        } catch {
          if (active) setState((previous) => ({ ...previous, status: 'invalid data' }));
        }
      };
      socket.onerror = () => {
        if (active) setState((previous) => ({ ...previous, status: 'connection error' }));
      };
      socket.onclose = () => {
        if (!active) return;
        setState((previous) => ({ ...previous, status: 'reconnecting' }));
        reconnectTimer = window.setTimeout(connect, 3000);
      };
    };

    connect();
    return () => {
      active = false;
      window.clearTimeout(reconnectTimer);
      socket?.close();
    };
  }, []);

  return state;
}

function UpdatedAt({ value }) {
  if (!value) return <span>Not yet updated</span>;
  return <span>Updated {new Date(value).toLocaleString()}</span>;
}

function FeedStatus({ loading, error, updatedAt }) {
  return (
    <div className="feed-status" aria-live="polite">
      {loading && <span>Loading…</span>}
      {error && <span className="error">Update failed: {error}</span>}
      {!loading && !error && <UpdatedAt value={updatedAt} />}
    </div>
  );
}

function getObservationLabel(observation) {
  return (
    observation.satellite_name ||
    observation.satellite ||
    observation.norad_cat_id ||
    observation.uuid ||
    'Unnamed observation'
  );
}

function App() {
  const [targetId, setTargetId] = useState('499');
  const [surveyId, setSurveyId] = useState(SURVEYS[0].id);
  const [imageRa, setImageRa] = useState(83.8221);
  const [imageDec, setImageDec] = useState(-5.3911);
  const satnogs = useLiveData('/api/satnogs');
  const horizons = useLiveData(`/api/horizons?target=${encodeURIComponent(targetId)}`);
  const skyfield = useLiveData(
    `/api/live?ra=${encodeURIComponent(imageRa)}&dec=${encodeURIComponent(imageDec)}`,
    60_000,
    SKYFIELD_API_BASE
  );
  const telemetry = useRadioTelemetry();

  const imageParams = new URLSearchParams({
    hips: surveyId,
    ra: String(imageRa),
    dec: String(imageDec),
    fov: '1.2',
    width: '900',
    height: '700',
    projection: 'TAN',
    format: 'jpg'
  });
  const imageUrl =
    `https://alasky.cds.unistra.fr/hips-image-services/hips2fits?${imageParams}`;

  const observations = Array.isArray(satnogs.data?.observations)
    ? satnogs.data.observations
    : [];
  const selectedTarget = HORIZONS_TARGETS.find((target) => target.id === targetId);

  return (
    <main className="app-shell">
      <header className="page-header">
        <div>
          <p className="eyebrow">Astronomy data dashboard</p>
          <h1>Live data, with sources and timestamps</h1>
          <p className="subtitle">
            Radio observations refresh every minute. Horizons reports calculated
            ephemerides; survey images are archival, not live telescope video.
          </p>
        </div>
      </header>

      <section className="dashboard-grid">
        <article className="panel telemetry-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Skyfield radio bridge</p>
              <h2>Live pointing &amp; telemetry</h2>
            </div>
            <span
              className={`tag connection-status ${
                telemetry.status === 'connected' ? 'is-connected' : ''
              }`}
            >
              WebSocket {telemetry.status}
            </span>
          </div>
          <p className="source-note">
            Apparent coordinates update from the Flask bridge; pointing uses the
            observer location configured on the server.
          </p>
          {skyfield.error && (
            <p className="error">Bridge request failed: {skyfield.error}</p>
          )}
          {skyfield.data?.pointing?.apparent && (
            <dl className="telemetry-grid">
              <div>
                <dt>Target</dt>
                <dd>{skyfield.data.pointing.target_id}</dd>
              </div>
              <div>
                <dt>Altitude</dt>
                <dd>{skyfield.data.pointing.apparent.altitude_deg}°</dd>
              </div>
              <div>
                <dt>Azimuth</dt>
                <dd>{skyfield.data.pointing.apparent.azimuth_deg}°</dd>
              </div>
              <div>
                <dt>Apparent RA / Dec</dt>
                <dd>
                  {skyfield.data.pointing.apparent.ra_hours}h /{' '}
                  {skyfield.data.pointing.apparent.dec_deg}°
                </dd>
              </div>
              <div>
                <dt>Above horizon</dt>
                <dd>
                  {skyfield.data.pointing.apparent.above_horizon ? 'Yes' : 'No'}
                </dd>
              </div>
              <div>
                <dt>Recent vetted observations</dt>
                <dd>{skyfield.data.observation_count ?? 0}</dd>
              </div>
              {telemetry.packet && (
                <>
                  <div>
                    <dt>Signal-to-noise</dt>
                    <dd>{telemetry.packet.snrDb} dB</dd>
                  </div>
                  <div>
                    <dt>Packet</dt>
                    <dd>{telemetry.packet.packetId}</dd>
                  </div>
                </>
              )}
            </dl>
          )}
          <FeedStatus
            loading={skyfield.loading}
            error={null}
            updatedAt={telemetry.packet?.timestamp || skyfield.data?.timestamp_utc}
          />
        </article>

        <article className="panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">SatNOGS Network</p>
              <h2>Recent radio observations</h2>
            </div>
            <FeedStatus
              loading={satnogs.loading}
              error={satnogs.error}
              updatedAt={satnogs.data?.fetchedAt}
            />
          </div>
          <p className="source-note">
            Source: <a href="https://network.satnogs.org/">SatNOGS Network API</a>
          </p>
          {observations.length > 0 ? (
            <ul className="observation-list">
              {observations.map((observation, index) => (
                <li key={observation.uuid || observation.id || index}>
                  <strong>{getObservationLabel(observation)}</strong>
                  <span>
                    {observation.start
                      ? new Date(observation.start).toLocaleString()
                      : observation.status || 'Observation record'}
                  </span>
                  {observation.status && (
                    <span className="tag">{observation.status}</span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            !satnogs.loading &&
            !satnogs.error && (
              <p className="empty-state">No observations were returned by the API.</p>
            )
          )}
        </article>

        <article className="panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">NASA/JPL</p>
              <h2>{selectedTarget?.name} ephemeris</h2>
            </div>
            <FeedStatus
              loading={horizons.loading}
              error={horizons.error}
              updatedAt={horizons.data?.fetchedAt}
            />
          </div>
          <label className="field-label" htmlFor="horizons-target">
            Solar-system target
          </label>
          <select
            id="horizons-target"
            value={targetId}
            onChange={(event) => setTargetId(event.target.value)}
          >
            {HORIZONS_TARGETS.map((target) => (
              <option key={target.id} value={target.id}>
                {target.name}
              </option>
            ))}
          </select>
          <p className="source-note">
            Source: <a href="https://ssd.jpl.nasa.gov/horizons/">JPL Horizons</a>.
            Geocentric apparent ephemeris; not an observatory measurement.
          </p>
          {horizons.data?.result && (
            <pre className="ephemeris-result">{horizons.data.result}</pre>
          )}
        </article>

        <article className="panel image-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">CDS sky survey</p>
              <h2>Survey image</h2>
            </div>
            <span className="tag">Archival imagery</span>
          </div>
          <div className="image-controls">
            <label>
              Survey
              <select
                value={surveyId}
                onChange={(event) => setSurveyId(event.target.value)}
              >
                {SURVEYS.map((survey) => (
                  <option key={survey.id} value={survey.id}>
                    {survey.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              RA (degrees)
              <input
                type="number"
                min="0"
                max="360"
                step="0.0001"
                value={imageRa}
                onChange={(event) => setImageRa(Number(event.target.value))}
              />
            </label>
            <label>
              Dec (degrees)
              <input
                type="number"
                min="-90"
                max="90"
                step="0.0001"
                value={imageDec}
                onChange={(event) => setImageDec(Number(event.target.value))}
              />
            </label>
          </div>
          <img
            className="survey-image"
            src={imageUrl}
            alt={`Archival ${SURVEYS.find((survey) => survey.id === surveyId)?.name} survey image`}
          />
          <p className="source-note">
            Source: <a href="https://aladin.cds.unistra.fr/">CDS HiPS2FITS</a>.
            Default view is centered on the Orion Nebula.
          </p>
        </article>
      </section>
    </main>
  );
}

export default App;
