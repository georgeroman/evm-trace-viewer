# EVM Trace Viewer

A web-based tool to decode and visualize EVM transaction traces. Enter a chain ID and transaction hash to see a hierarchical view of all internal calls with decoded function signatures and parameters.

## Features

- **Multi-chain support** - Works with any EVM chain listed on chainlist.org
- **Automatic RPC discovery** - Finds working RPC endpoints that support `debug_traceTransaction`
- **Custom RPC support** - Bring your own RPC endpoint if preferred
- **Function decoding** - Decodes function selectors using 4byte.directory
- **Contract name resolution** - Fetches contract names from Sourcify
- **Revert reason decoding** - Shows decoded error messages for failed transactions
- **Tenderly-style UI** - Clean tree view with collapsible nodes and connecting lines
- **Copy to clipboard** - Easy copying of addresses and calldata

## Usage

1. Open `src/index.html` in a browser, or serve it with any static file server:
   ```bash
   cd src && python3 -m http.server 8080
   ```

2. Enter the **Chain ID** (e.g., 1 for Ethereum, 8453 for Base)

3. Optionally enter a **Custom RPC** URL if you have a preferred endpoint

4. Enter the **Transaction Hash**

5. Click **Trace Transaction**

## Tech Stack

- Vanilla JavaScript (no framework)
- Custom CSS with dark theme
- No build step required

## External APIs

| API | Purpose |
|-----|---------|
| [chainlist.org](https://chainlist.org) | RPC endpoint discovery |
| [4byte.directory](https://4byte.directory) | Function selector decoding |
| [Sourcify](https://sourcify.dev) | Contract name resolution |

## Project Structure

```
evm-trace-viewer/
├── src/
│   ├── index.html    # Main HTML document
│   ├── style.css     # All styling
│   └── script.js     # Application logic
├── README.md
└── CLAUDE.md
```

## Limitations

- Requires RPC endpoints that support `debug_traceTransaction` with `callTracer`
- Some public RPCs may return incomplete traces or not support debug methods
- For best results, use archive node RPCs (Alchemy, Infura, QuickNode, etc.)

## License

MIT
