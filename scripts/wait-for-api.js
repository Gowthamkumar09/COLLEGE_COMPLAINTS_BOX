const HEALTH_URL = 'http://127.0.0.1:5000/api/health';
const RETRY_INTERVAL_MS = 500;
const STARTUP_TIMEOUT_MS = 30000;

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function waitForApi() {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  console.log('Waiting for the backend API to become ready...');

  while (Date.now() < deadline) {
    try {
      const response = await fetch(HEALTH_URL, {
        signal: AbortSignal.timeout(1000)
      });
      if (response.ok) {
        const health = await response.json();
        if (health.status === 'OK') {
          console.log('Backend API is ready.');
          return;
        }
      }
    } catch {
      // The backend may still be initializing or listening on its port.
    }

    await delay(RETRY_INTERVAL_MS);
  }

  console.error(`Backend API did not become ready at ${HEALTH_URL} within 30 seconds.`);
  process.exitCode = 1;
}

waitForApi();
