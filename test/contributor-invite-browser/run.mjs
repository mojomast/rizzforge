// Reuse the owner-labelled disposable installation and its exact cleanup.
process.argv[2]='--invite';
await import('../contributor-browser/run.mjs');
