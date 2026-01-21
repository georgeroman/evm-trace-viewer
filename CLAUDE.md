# Claude Context for EVM Trace Viewer

## Project Overview

This is a single-page web application that visualizes EVM transaction traces. It takes a chain ID and transaction hash, fetches the trace using `debug_traceTransaction`, and displays a hierarchical tree view of all internal calls with decoded function signatures.

## Architecture

### Files

- **src/index.html** - Simple HTML structure with input fields and output containers
- **src/style.css** - Dark theme styling inspired by GitHub/Tenderly
- **src/script.js** - All application logic in a single IIFE

### Key Data Flow

1. User enters chain ID and tx hash
2. Fetch RPC list from chainlist.org
3. Try RPCs until finding one that supports `debug_traceTransaction`
4. Fetch trace using `callTracer`
5. Recursively render the call tree, fetching contract names and decoding selectors

## Important Patterns

### Caching
- `selectorCache` - Caches 4byte.directory lookups
- `contractNameCache` - Caches Sourcify contract name lookups (keyed by `chainId:address`)

### Error Handling
- `hasCallError(call)` / `getCallError(call)` - Handle various RPC response formats for errors
- `decodeRevertReason(output)` - Decodes Error(string) and Panic(uint256)
- `decodeCustomError(output)` - Decodes custom errors via 4byte.directory
- `findInnermostError(call)` - Recursively finds the deepest error in the call tree

### Signature Parsing
- `parseSignature(sig)` - Parses function signatures handling nested tuples like `(address,bool,uint256,bytes)[]`
- `isDynamicType(paramType)` - Determines if an ABI type is dynamic (for display purposes)

### Parameter Decoding
- `decodeParamsFromData(data, paramTypes)` - Decodes raw hex data given param types
- `decodeParams(input, paramTypes)` - Wrapper that strips the 4-byte selector first

## External APIs

### Chainlist
- URL: `https://chainlist.org/rpcs.json`
- Returns array of chains with `chainId`, `rpc[]`, and `explorers[]`

### 4byte.directory
- URL: `https://www.4byte.directory/api/v1/signatures/?hex_signature={selector}`
- Results sorted by ID (lower = more likely to be the standard method)

### Sourcify
- URL: `https://sourcify.dev/server/files/any/{chainId}/{address}`
- Contract name extracted from `metadata.json` -> `settings.compilationTarget`

## Styling Conventions

- Dark theme with CSS variables in `:root`
- Color coding: CALL=blue, STATICCALL=gray, DELEGATECALL=orange, CREATE=green
- Contract names in cyan, function names in purple, addresses in blue, numbers in green
- Tree structure uses CSS pseudo-elements for connecting lines

## Common Modifications

### Adding new call type colors
Edit `.call-type.{TYPE}` in style.css

### Changing how parameters are displayed
Modify the loop in `renderCall()` that processes decoded params

### Adding new error decoders
Add to `decodeRevertReason()` for standard errors or `decodeCustomError()` for custom ones

## Testing

Test with various transaction types:
- Simple ETH transfer (no calldata)
- Token transfer (decoded params)
- Complex DeFi transaction (nested calls)
- Failed transaction (revert reason display)
- CREATE/CREATE2 (contract deployment)
