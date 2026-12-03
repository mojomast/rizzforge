const port = Number(process.env.PORT);
try {
  const response = await fetch(`http://127.0.0.1:${port}/readyz`, {
    headers: { Host: new URL(process.env.RIZZFORGE_ORIGIN || `http://127.0.0.1:${port}`).host },
    signal: AbortSignal.timeout(2000), redirect: 'error',
  });
  if (response.status !== 200) process.exitCode = 1;
  await response.body?.cancel();
} catch {
  process.exitCode = 1;
}
