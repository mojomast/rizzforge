// Host-side loopback-only byte relay to the disposable internal network.
import net from 'node:net';
const [host, port] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+\.\d+$/.test(host) || !/^[1-9]\d*$/.test(port)) throw Error('invalid fixture address');
net.createServer(client => {
  const upstream = net.connect(7410, host);
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
  client.pipe(upstream).pipe(client);
}).listen(Number(port), '127.0.0.1');
