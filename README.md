# Astronomy Data Dashboard

A React dashboard for exploring recent SatNOGS radio observations, JPL Horizons
ephemerides, Skyfield pointing calculations, and archival CDS sky-survey images.
The survey images are archival data, not live telescope video. The radio bridge
streams sample telemetry values; it is a software demo, not a connection to a
physical radio receiver or telescope.

## Run locally

Requirements: Node.js 22.12+ and Python 3.10+.

1. Install the frontend dependencies: `npm ci`.
2. Install the Python service dependencies: `python -m pip install -r requirements.txt`.
3. In separate terminals, start each service:

   ```sh
   node server.mjs
   ```

   ```sh
   python skyfield_flask_bridge.py
   ```

4. Start the frontend with `npm run dev`, then open the local address printed by Vite.

The Node API listens on port 8000 and proxies SatNOGS and JPL Horizons. The Flask
bridge listens on port 5000 and serves Skyfield calculations and the radio
WebSocket. On first use, Skyfield downloads its DE421 ephemeris data.

Run the Node API tests with `npm test`. Run the Flask bridge tests with
`python -m unittest`.

## Publish the dashboard

The repository includes a GitHub Actions workflow that builds and publishes the
frontend to GitHub Pages on pushes to `main`. In **Settings → Pages**, set the
build and deployment source to **GitHub Actions**. The repository is public, so
the published site can be viewed by anyone once the workflow completes.

GitHub Pages hosts only the frontend. To enable the live feeds on the public
site, deploy `server.mjs` and `skyfield_flask_bridge.py` to publicly reachable
services that support HTTP and WebSockets. Then add these repository Actions
variables under **Settings → Secrets and variables → Actions → Variables**:

| Variable | Value |
| --- | --- |
| `VITE_API_BASE_URL` | Public base URL of the Node service, such as `https://api.example.com` |
| `VITE_SKYFIELD_API_BASE_URL` | Public base URL of the Flask bridge, such as `https://skyfield.example.com` |
| `VITE_SKYFIELD_WS_URL` | WebSocket base URL of the Flask bridge, such as `wss://skyfield.example.com` |

Also configure the Node service's `FRONTEND_ORIGINS` environment variable with
the GitHub Pages origin `https://stephenandrewvegagarcia.github.io` (or the
origin for your custom domain) so browsers can call its API. The Flask bridge
currently allows cross-origin requests. Re-run the workflow after setting or
changing the frontend variables; these values are embedded at build time.

## Data sources

- [SatNOGS Network API](https://network.satnogs.org/)
- [NASA/JPL Horizons](https://ssd.jpl.nasa.gov/horizons/)
- [Skyfield](https://rhodesmill.org/skyfield/)
- [CDS HiPS2FITS sky surveys](https://aladin.cds.unistra.fr/)

## License

See [LICENSE](LICENSE).
