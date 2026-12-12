# Codex Live Remote probe

Run this development probe from a LARP checkout with its locked dependencies installed.

```sh
node scripts/codex-remote-probe.mts
```

The probe starts the bundled App Server on stdio with a disposable Codex profile. A loopback
HTTP server supplies an artificial model, and a loopback WebSocket simulates Codex's relay and
a subscribed phone. It uses synthetic credentials and deletes its files. The installed LARP
daemon, actual ChatGPT account and paired devices are untouched.

The client on stdio and the mock phone subscribe to the same conversation. The phone can
steer and interrupt its active turn, decline a command approval shown to both clients, and
start a turn the stdio client can observe. The model fixture verifies that the steering
message reached the original turn.

A Codex profile separates history and authentication. The remote connection has access to
the App Server's host RPCs. The unconfined test checks this by reading a synthetic sibling
file outside both the profile and workspace through the paired connection.

On Linux with Bubblewrap, a system Node installation and user namespaces enabled, the
confined run gives the App Server access to its fixture workspace, its profile and system
programs. The same remote operations work and the sibling file is inaccessible. This can
be run with the model and relay on an isolated loopback namespace.

```sh
unshare --user --map-root-user --net sh -c 'ip link set lo up && exec node scripts/codex-remote-probe.mts --confined'
```

For a real pairing, the host needs access to Codex's relay and a dedicated OS-confined
environment. The phone controls that environment. Keep it separate from the user's default
Codex profile, guarded LARP helpers, daemon sockets, and other host services. LARP also
needs to follow turns started remotely when its own composer is idle and to handle shared
approval resolution. The probe verifies the provider path without enabling a relay for a
normal LARP session.

[Codex remote-control commands](https://learn.chatgpt.com/docs/developer-commands#codex-remote-control) ·
[Pinned App Server transport tests](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/app-server/tests/suite/v2/remote_control.rs)
