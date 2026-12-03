# Provision a self-hosted tenant

A tenant is **one fresh rizzforge installation**. This profile uses the unchanged production entrypoint from the local image, a new container, a dedicated Docker bridge, and a new local named volume mounted at `/data`. Each container has its own PostgreSQL process and Unix socket, bootstrap state, one installation owner, and enrollments. There is no shared database, shared admin, or tenant-switching login.

Use a trusted Linux Docker host with the local `/var/run/docker.sock`, Python 3, and a trusted locally built/loaded **production** image. The tool pins this socket (not a Docker context) and never pulls an image. Use Docker Engine 28+ on shared networks: older versions have a [documented L2 localhost-publishing issue](https://docs.docker.com/engine/network/port-publishing/). Verify reachability from a second host before production use. The profile publishes only the API on IPv4 `127.0.0.1`; it is not an egress firewall or a sandbox from the host, its users, or Docker administrators. Do not attach other containers to the tenant network, share volumes, or expose this HTTP setup profile on public interfaces. Use separate Docker hosts where you don't trust the other host operators.

## Create and confirm

Choose a new lowercase slug (max 40 characters) and an unused port in `1024–65535` for each tenant. Run provisioning sequentially on the host. Use a private directory for the receipts; the example refuses to overwrite a file. Run from the repository root:

```sh
# Replace with the trusted image already available in the local daemon.
image=rizzforge:local
umask 077
set -o noclobber
python3 infra/tenant-deploy/tenant.py provision north 18101 "$image" > north.json
python3 infra/tenant-deploy/tenant.py provision south 18102 "$image" > south.json
python3 infra/tenant-deploy/tenant.py verify north.json
python3 infra/tenant-deploy/tenant.py verify south.json
```

`provision` refuses existing resource names and ports reserved by other profile deployments, including stopped ones. `verify` pins the exact container, image, network, port, allocation labels, actual `/data` mount, PostgreSQL system identifier, and installation fingerprint. It compares the fingerprint served on the host loopback port with the one served from inside the confirmed container. The JSON receipt contains no credentials; keep the original in a location that unauthorized users cannot modify. It is an operator check, not cryptographic attestation against Docker administrators.

If either command fails, stop before retrieving a token. The helper never adopts, overwrites, stops, or deletes resources. Provision failures after allocation may leave new resources, including a running instance, and shell redirection may leave an empty receipt. Inspect the exact names and allocation ID printed to stderr (`rizzforge-tenant-<slug>`, `...-data`, `...-net`). Do not reuse a failed receipt, rerun against existing storage, or delete an unknown resource. Investigate before any manual cleanup; use a new slug and port for a separate fresh attempt.

## Set up and enroll

1. Create a **dedicated browser profile per tenant and per participant**, including owners. Different ports on `127.0.0.1` do **not** separate browser cookies. Do not open the sibling tenant in that profile, even in a different tab. A sibling still rejects a wrong-instance credential, but a shared browser profile could send the cookie to the wrong local service and overwrite the legitimate local cookie.
2. After successful `verify`, use the port in that receipt for `http://127.0.0.1:<port>/setup`. In an authorized **private terminal on the Docker host** only, run `docker --host unix:///var/run/docker.sock exec <receipt-containerId> cat /data/setup-token`. Enter the one-time value only in the matching setup form, and choose the owner name and first project. Never use the unqualified container name suggested in the image's generic startup log. Do not log or save the token. The setup file is spent after successful owner creation. For remote operator setup use the [authorized SSH forwarding guide](../README.md) with the **same port at both ends**.
3. From the correct tenant's **People & devices**, follow [onboarding](../../docs/onboarding.md) to invite and approve each browser or agent separately. Match the receipt's instance fingerprint with the owner's welcome packet and verify the intended device fingerprint before approval. Revocations affect that tenant's credentials only.

For routine restart, stop and start the **same container** by its exact ID; verify again with the original receipt. Back up that deployment's own named volume using [the cold backup procedure](../README.md). Do not share the volume or use a cloned/restored volume to create a new tenant; a restore carries the original installation identity. Container replacement and restore are manual maintenance, not `provision` operations, and invalidate the original container receipt.

See the [production-image evidence and limits](../../docs/proofs/tenant-provision.md).
