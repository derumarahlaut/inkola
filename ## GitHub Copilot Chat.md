## GitHub Copilot Chat

- Extension: 0.38.2 (prod)
- VS Code: 1.110.1 (61b3d0ab13be7dda2389f1d3e60a119c7f660cc3)
- OS: linux 6.8.0-100-generic x64
- Remote Name: ssh-remote
- Extension Kind: Workspace
- GitHub Account: derumarahlaut

## Network

User Settings:
```json
  "http.systemCertificatesNode": true,
  "github.copilot.advanced.debug.useElectronFetcher": true,
  "github.copilot.advanced.debug.useNodeFetcher": false,
  "github.copilot.advanced.debug.useNodeFetchFetcher": true
```

Connecting to https://api.github.com:
- DNS ipv4 Lookup: 20.205.243.168 (20 ms)
- DNS ipv6 Lookup: Error (120 ms): getaddrinfo EAI_AGAIN api.github.com
- Proxy URL: None (1 ms)
- Electron fetch: Unavailable
- Node.js https (active): Error (109 ms): Error: getaddrinfo EAI_AGAIN api.github.com
	at GetAddrInfoReqWrap.onlookupall [as oncomplete] (node:dns:122:26)
- Node.js fetch (configured): Error (77 ms): TypeError: fetch failed
	at node:internal/deps/undici/undici:14902:13
	at process.processTicksAndRejections (node:internal/process/task_queues:105:5)
	at async n._fetch (/root/.vscode-server/extensions/github.copilot-chat-0.38.2/dist/extension.js:5001:4900)
	at async n.fetch (/root/.vscode-server/extensions/github.copilot-chat-0.38.2/dist/extension.js:5001:4212)
	at async d (/root/.vscode-server/extensions/github.copilot-chat-0.38.2/dist/extension.js:5033:190)
	at async Jm._executeContributedCommand (file:///root/.vscode-server/cli/servers/Stable-61b3d0ab13be7dda2389f1d3e60a119c7f660cc3/server/out/vs/workbench/api/node/extensionHostProcess.js:494:48672)
  Error: getaddrinfo EAI_AGAIN api.github.com
  	at GetAddrInfoReqWrap.onlookupall [as oncomplete] (node:dns:122:26)

Connecting to https://api.githubcopilot.com/_ping:
- DNS ipv4 Lookup: 140.82.113.22 (17 ms)
- DNS ipv6 Lookup: Error (127 ms): getaddrinfo EAI_AGAIN api.githubcopilot.com
- Proxy URL: None (1 ms)
- Electron fetch: Unavailable
- Node.js https (active): HTTP 200 (788 ms)
- Node.js fetch (configured): Error (109 ms): TypeError: fetch failed
	at node:internal/deps/undici/undici:14902:13
	at process.processTicksAndRejections (node:internal/process/task_queues:105:5)
	at async n._fetch (/root/.vscode-server/extensions/github.copilot-chat-0.38.2/dist/extension.js:5001:4900)
	at async n.fetch (/root/.vscode-server/extensions/github.copilot-chat-0.38.2/dist/extension.js:5001:4212)
	at async d (/root/.vscode-server/extensions/github.copilot-chat-0.38.2/dist/extension.js:5033:190)
	at async Jm._executeContributedCommand (file:///root/.vscode-server/cli/servers/Stable-61b3d0ab13be7dda2389f1d3e60a119c7f660cc3/server/out/vs/workbench/api/node/extensionHostProcess.js:494:48672)
  Error: getaddrinfo EAI_AGAIN api.githubcopilot.com
  	at GetAddrInfoReqWrap.onlookupall [as oncomplete] (node:dns:122:26)

Connecting to https://copilot-proxy.githubusercontent.com/_ping:
- DNS ipv4 Lookup: Error (135 ms): getaddrinfo ENOTFOUND copilot-proxy.githubusercontent.com
- DNS ipv6 Lookup: Error (41 ms): getaddrinfo EAI_AGAIN copilot-proxy.githubusercontent.com
- Proxy URL: None (1 ms)
- Electron fetch: Unavailable
- Node.js https (active): Error (254 ms): Error: getaddrinfo EAI_AGAIN copilot-proxy.githubusercontent.com
	at GetAddrInfoReqWrap.onlookupall [as oncomplete] (node:dns:122:26)
- Node.js fetch (configured): HTTP 200 (319 ms)

Connecting to https://mobile.events.data.microsoft.com: HTTP 404 (238 ms)
Connecting to https://dc.services.visualstudio.com: HTTP 404 (592 ms)
Connecting to https://copilot-telemetry.githubusercontent.com/_ping: Error (99 ms): Error: getaddrinfo EAI_AGAIN copilot-telemetry.githubusercontent.com
	at GetAddrInfoReqWrap.onlookupall [as oncomplete] (node:dns:122:26)
Connecting to https://copilot-telemetry.githubusercontent.com/_ping: HTTP 200 (795 ms)
Connecting to https://default.exp-tas.com: Error (158 ms): Error: getaddrinfo EAI_AGAIN default.exp-tas.com
	at GetAddrInfoReqWrap.onlookupall [as oncomplete] (node:dns:122:26)

Number of system certificates: 435

## Documentation

In corporate networks: [Troubleshooting firewall settings for GitHub Copilot](https://docs.github.com/en/copilot/troubleshooting-github-copilot/troubleshooting-firewall-settings-for-github-copilot).