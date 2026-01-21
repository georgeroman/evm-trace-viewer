(function() {
    'use strict';

    const selectorCache = new Map();
    const contractNameCache = new Map();
    let chainData = null;
    let currentChainId = 1;
    let currentExplorerUrl = 'https://blockscan.com';

    const elements = {
        chainId: document.getElementById('chainId'),
        customRpc: document.getElementById('customRpc'),
        txHash: document.getElementById('txHash'),
        traceBtn: document.getElementById('traceBtn'),
        status: document.getElementById('status'),
        traceOutput: document.getElementById('traceOutput'),
        traceTree: document.getElementById('traceTree'),
        expandAllBtn: document.getElementById('expandAllBtn'),
        collapseAllBtn: document.getElementById('collapseAllBtn')
    };

    async function fetchChainData() {
        if (chainData) return chainData;

        const response = await fetch('https://chainlist.org/rpcs.json');
        if (!response.ok) {
            throw new Error('Failed to fetch chain data from chainlist.org');
        }
        chainData = await response.json();
        return chainData;
    }

    function getChainRPCs(chains, chainId) {
        const chain = chains.find(c => c.chainId === chainId);
        if (!chain) {
            throw new Error(`Chain ID ${chainId} not found`);
        }

        const rpcs = chain.rpc
            .filter(rpc => {
                if (typeof rpc === 'string') {
                    return !rpc.includes('${') && rpc.startsWith('http');
                }
                return rpc.url && !rpc.url.includes('${') && rpc.url.startsWith('http');
            })
            .map(rpc => typeof rpc === 'string' ? rpc : rpc.url);

        if (rpcs.length === 0) {
            throw new Error(`No public RPC endpoints available for chain ${chainId}`);
        }

        return rpcs;
    }

    function getExplorerUrl(chains, chainId) {
        const chain = chains.find(c => c.chainId === chainId);
        if (!chain || !chain.explorers || chain.explorers.length === 0) {
            return 'https://blockscan.com';
        }
        return chain.explorers[0].url.replace(/\/$/, '');
    }

    async function fetchContractName(address) {
        const cacheKey = `${currentChainId}:${address.toLowerCase()}`;
        if (contractNameCache.has(cacheKey)) {
            return contractNameCache.get(cacheKey);
        }

        try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 5000);

            // Use Sourcify API to get contract metadata
            const response = await fetch(
                `https://sourcify.dev/server/files/any/${currentChainId}/${address}`,
                { signal: controller.signal }
            );
            clearTimeout(timeout);

            if (!response.ok) {
                contractNameCache.set(cacheKey, null);
                return null;
            }

            const data = await response.json();

            // Find metadata.json in the response
            if (data.files) {
                const metadataFile = data.files.find(f => f.name === 'metadata.json');
                if (metadataFile && metadataFile.content) {
                    const metadata = JSON.parse(metadataFile.content);
                    // Contract name is in settings.compilationTarget
                    const compilationTarget = metadata.settings?.compilationTarget;
                    if (compilationTarget) {
                        const contractName = Object.values(compilationTarget)[0];
                        contractNameCache.set(cacheKey, contractName);
                        return contractName;
                    }
                }
            }

            contractNameCache.set(cacheKey, null);
            return null;
        } catch {
            contractNameCache.set(cacheKey, null);
            return null;
        }
    }

    async function traceTransaction(rpcUrl, txHash) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30000);

        try {
            // Try with full tracer config first
            const response = await fetch(rpcUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    method: 'debug_traceTransaction',
                    params: [txHash, {
                        tracer: 'callTracer',
                        tracerConfig: {
                            onlyTopCall: false,
                            withLog: false  // Some RPCs don't support withLog
                        }
                    }],
                    id: 1
                }),
                signal: controller.signal
            });

            clearTimeout(timeout);

            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            const data = await response.json();

            if (data.error) {
                throw new Error(data.error.message || 'Trace failed');
            }

            return data.result;
        } catch (error) {
            clearTimeout(timeout);
            throw error;
        }
    }

    async function traceWithFallback(chainId, txHash, onStatus) {
        const chains = await fetchChainData();
        const rpcs = getChainRPCs(chains, chainId);

        const errors = [];
        const maxAttempts = Math.min(rpcs.length, 15);

        for (let i = 0; i < maxAttempts; i++) {
            const rpcUrl = rpcs[i];
            const hostname = new URL(rpcUrl).hostname;

            onStatus(`Trying RPC ${i + 1}/${maxAttempts}: ${hostname}...`);

            try {
                const trace = await traceTransaction(rpcUrl, txHash);
                return { trace, rpcUrl };
            } catch (error) {
                errors.push(`${hostname}: ${error.message}`);
            }
        }

        throw new Error(`All ${maxAttempts} RPCs failed to trace transaction:\n${errors.slice(0, 5).join('\n')}${errors.length > 5 ? `\n... and ${errors.length - 5} more` : ''}`);
    }

    async function decodeSelector(selector) {
        if (selectorCache.has(selector)) {
            return selectorCache.get(selector);
        }

        try {
            const response = await fetch(`https://www.4byte.directory/api/v1/signatures/?hex_signature=${selector}`);
            if (!response.ok) {
                selectorCache.set(selector, []);
                return [];
            }

            const data = await response.json();
            const signatures = data.results
                .sort((a, b) => a.id - b.id)
                .map(r => r.text_signature);
            selectorCache.set(selector, signatures);
            return signatures;
        } catch {
            selectorCache.set(selector, []);
            return [];
        }
    }

    function formatValue(value) {
        if (!value || value === '0x0' || value === '0x') return null;
        const wei = BigInt(value);
        if (wei === 0n) return null;
        const eth = Number(wei) / 1e18;
        if (eth < 0.0001) {
            return `${wei} wei`;
        }
        return `${eth.toFixed(6)} ETH`;
    }

    function formatGas(gas) {
        if (!gas) return '';
        const num = parseInt(gas, 16);
        return num.toLocaleString();
    }


    function parseSignature(sig) {
        // Find the function name (everything before first '(')
        const firstParen = sig.indexOf('(');
        if (firstParen === -1) return { name: sig, params: [] };

        const name = sig.slice(0, firstParen);

        // Extract params string (handle nested parens for tuples)
        // Find matching closing paren for the first open paren
        let depth = 0;
        let paramsEnd = -1;
        for (let i = firstParen; i < sig.length; i++) {
            if (sig[i] === '(') depth++;
            else if (sig[i] === ')') {
                depth--;
                if (depth === 0) {
                    paramsEnd = i;
                    break;
                }
            }
        }

        if (paramsEnd === -1) return { name, params: [] };

        const paramsStr = sig.slice(firstParen + 1, paramsEnd);
        if (!paramsStr) return { name, params: [] };

        // Split params by comma, respecting nested parens and brackets
        const params = [];
        depth = 0;
        let current = '';

        for (const char of paramsStr) {
            if (char === '(' || char === '[') depth++;
            else if (char === ')' || char === ']') depth--;

            if (char === ',' && depth === 0) {
                params.push(current.trim());
                current = '';
            } else {
                current += char;
            }
        }
        if (current.trim()) params.push(current.trim());

        return { name, params };
    }

    function isDynamicType(paramType) {
        // Check if type is dynamic (variable length)
        // Dynamic types: bytes, string, T[], T[k] for dynamic T, tuples containing dynamic types

        // Arrays are dynamic
        if (paramType.endsWith('[]')) return true;

        // Fixed-size arrays of dynamic types are dynamic
        const fixedArrayMatch = paramType.match(/^(.+)\[(\d+)\]$/);
        if (fixedArrayMatch) {
            return isDynamicType(fixedArrayMatch[1]);
        }

        // bytes and string are dynamic
        if (paramType === 'bytes' || paramType === 'string') return true;

        // Tuples - check if starts with '('
        if (paramType.startsWith('(')) {
            // Parse tuple components and check if any are dynamic
            const inner = paramType.slice(1, -1);
            let depth = 0;
            let current = '';
            for (const char of inner) {
                if (char === '(' || char === '[') depth++;
                else if (char === ')' || char === ']') depth--;

                if (char === ',' && depth === 0) {
                    if (isDynamicType(current.trim())) return true;
                    current = '';
                } else {
                    current += char;
                }
            }
            if (current.trim() && isDynamicType(current.trim())) return true;
            return false;
        }

        return false;
    }

    function decodeParamsFromData(data, paramTypes) {
        if (!data || data.length === 0 || paramTypes.length === 0) return [];

        const decoded = [];
        let offset = 0;

        for (const paramType of paramTypes) {
            if (offset >= data.length) break;

            const chunk = data.slice(offset, offset + 64);
            if (!chunk) break;

            let value;
            let isDynamic = false;

            // Check if this is a dynamic type
            if (isDynamicType(paramType)) {
                isDynamic = true;
                if (paramType.endsWith('[]')) {
                    value = '[array]';
                } else if (paramType.startsWith('(')) {
                    value = '[tuple]';
                } else {
                    value = '[dynamic]';
                }
            } else if (paramType === 'address') {
                value = '0x' + chunk.slice(24);
            } else if (paramType.startsWith('uint') || paramType.startsWith('int')) {
                const bn = BigInt('0x' + (chunk || '0'));
                value = bn.toString();
            } else if (paramType === 'bool') {
                value = chunk.endsWith('1') ? 'true' : 'false';
            } else if (paramType === 'bytes32' || /^bytes([1-9]|[12][0-9]|3[01])$/.test(paramType)) {
                // Fixed-size bytes (bytes1-bytes32) - show full hex
                value = '0x' + chunk;
            } else if (paramType.startsWith('(')) {
                // Static tuple - for now just show as tuple
                value = '[tuple]';
            } else {
                value = '0x' + chunk;
            }

            decoded.push({ type: paramType, value, isDynamic });
            offset += 64;
        }

        return decoded;
    }

    function decodeParams(input, paramTypes) {
        if (!input || input.length <= 10 || paramTypes.length === 0) return [];
        // Strip the 4-byte selector (10 hex chars including 0x prefix)
        const data = input.slice(10);
        return decodeParamsFromData(data, paramTypes);
    }

    function decodeRevertReason(output) {
        if (!output || output === '0x' || output.length < 10) return null;

        const selector = output.slice(0, 10).toLowerCase();

        // Error(string) selector: 0x08c379a0
        if (selector === '0x08c379a0') {
            try {
                // Decode ABI-encoded string
                const data = output.slice(10);
                // Skip offset (32 bytes) and length (32 bytes), then read string
                const stringOffset = parseInt(data.slice(0, 64), 16) * 2;
                const stringLength = parseInt(data.slice(stringOffset, stringOffset + 64), 16);
                const stringData = data.slice(stringOffset + 64, stringOffset + 64 + stringLength * 2);
                const decoded = decodeURIComponent(stringData.replace(/[0-9a-f]{2}/g, '%$&'));
                return `Error: ${decoded}`;
            } catch {
                return null;
            }
        }

        // Panic(uint256) selector: 0x4e487b71
        if (selector === '0x4e487b71') {
            const panicCode = parseInt(output.slice(10, 74), 16);
            const panicReasons = {
                0x00: 'Generic panic',
                0x01: 'Assert failed',
                0x11: 'Arithmetic overflow/underflow',
                0x12: 'Division by zero',
                0x21: 'Invalid enum value',
                0x22: 'Storage encoding error',
                0x31: 'Empty array pop',
                0x32: 'Array index out of bounds',
                0x41: 'Memory allocation overflow',
                0x51: 'Zero internal function'
            };
            return `Panic: ${panicReasons[panicCode] || `Code ${panicCode}`}`;
        }

        // Try to decode custom error using 4byte.directory
        return null;
    }

    async function decodeCustomError(output) {
        if (!output || output === '0x' || output.length < 10) return null;

        const selector = output.slice(0, 10).toLowerCase();

        // Skip standard Error and Panic
        if (selector === '0x08c379a0' || selector === '0x4e487b71') {
            return decodeRevertReason(output);
        }

        // Try to decode custom error selector
        const signatures = await decodeSelector(selector);
        if (signatures.length > 0) {
            const sig = signatures[0]; // Full signature like "TooMuchSlippage(uint256,uint256)"
            const parsed = parseSignature(sig);

            // Build signature with types: ErrorName(type1, type2, ...)
            const sigWithTypes = parsed.params.length > 0
                ? `${parsed.name}(${parsed.params.join(', ')})`
                : `${parsed.name}()`;

            // Try to decode parameters if any (strip selector first)
            if (parsed.params.length > 0) {
                const data = output.slice(10); // Remove 0x + 4-byte selector
                const decoded = decodeParamsFromData(data, parsed.params);
                if (decoded.length > 0) {
                    const paramValues = decoded.map(d => d.value).join(', ');
                    return `${sigWithTypes} → ${paramValues}`;
                }
            }
            return sigWithTypes;
        }

        return `Unknown error: ${selector}`;
    }

    // Known error selectors
    const ERROR_SELECTORS = {
        '0x08c379a0': 'Error',       // Error(string)
        '0x4e487b71': 'Panic',       // Panic(uint256)
    };

    // Check if output looks like an error (has error selector)
    function outputLooksLikeError(output) {
        if (!output || output === '0x' || output.length < 10) return false;
        const selector = output.slice(0, 10).toLowerCase();
        // Check known error selectors
        if (ERROR_SELECTORS[selector]) return true;
        // Could be a custom error - heuristic: errors typically have structured data
        // A successful return of just a boolean would be 0x + 64 hex = 66 chars
        // Most custom errors have a selector + some data
        return false;
    }

    // Check if a call has an error (handles various RPC formats)
    function hasCallError(call) {
        if (call.error) return true;
        if (call.reverted === true) return true;
        // Some RPCs set revertReason without error field
        if (call.revertReason) return true;
        // Check if output looks like an error
        if (outputLooksLikeError(call.output)) return true;
        return false;
    }

    // Get error text from call (handles various formats)
    function getCallError(call) {
        if (call.error) return call.error;
        if (call.revertReason) return call.revertReason;
        if (call.reverted === true) return 'execution reverted';
        if (outputLooksLikeError(call.output)) return 'execution reverted';
        return null;
    }

    // Find the innermost (deepest) error in the call tree
    function findInnermostError(call) {
        let deepestError = null;
        let deepestDepth = -1;

        function traverse(node, depth) {
            // Check children first (we want the deepest)
            if (node.calls && node.calls.length > 0) {
                for (const child of node.calls) {
                    traverse(child, depth + 1);
                }
            }

            // If this node has an error and is deeper than current deepest
            if (hasCallError(node) && depth > deepestDepth) {
                deepestError = {
                    call: node,
                    depth: depth,
                    error: getCallError(node),
                    output: node.output
                };
                deepestDepth = depth;
            }
        }

        traverse(call, 0);
        return deepestError;
    }

    function createCopyIcon(textToCopy) {
        const icon = document.createElement('span');
        icon.className = 'copy-icon';
        icon.innerHTML = '&#x2398;';
        icon.title = 'Copy';
        icon.addEventListener('click', async (e) => {
            e.stopPropagation();
            e.preventDefault();
            try {
                await navigator.clipboard.writeText(textToCopy);
                icon.classList.add('copied');
                icon.innerHTML = '&#x2713;';
                setTimeout(() => {
                    icon.classList.remove('copied');
                    icon.innerHTML = '&#x2398;';
                }, 1500);
            } catch {
                // Clipboard write failed
            }
        });
        return icon;
    }

    function getBlockExplorerAddressUrl(address) {
        return `${currentExplorerUrl}/address/${address}`;
    }

    async function renderCall(call, depth, parentGuides = []) {
        const node = document.createElement('div');
        node.className = 'call-node';

        const hasChildren = call.calls && call.calls.length > 0;
        const isRoot = depth === 0;

        // Main row
        const row = document.createElement('div');
        row.className = 'call-row';

        // Indent guides
        const indent = document.createElement('div');
        indent.className = 'call-indent';

        for (const guide of parentGuides) {
            const guideEl = document.createElement('div');
            guideEl.className = `indent-guide ${guide}`;
            indent.appendChild(guideEl);
        }

        // Toggle button area
        const toggle = document.createElement('div');
        toggle.className = `call-toggle ${isRoot ? 'root' : ''} ${!hasChildren ? 'no-children' : ''}`;

        const toggleBtn = document.createElement('div');
        toggleBtn.className = 'toggle-btn';
        toggleBtn.textContent = hasChildren ? '−' : '';
        toggle.appendChild(toggleBtn);

        indent.appendChild(toggle);
        row.appendChild(indent);

        // Content
        const content = document.createElement('div');
        content.className = 'call-content';

        // Call type badge
        const typeBadge = document.createElement('span');
        typeBadge.className = `call-type ${call.type}`;
        typeBadge.textContent = call.type;
        content.appendChild(typeBadge);

        // Call info
        const info = document.createElement('div');
        info.className = 'call-info';

        const mainLine = document.createElement('div');
        mainLine.className = 'call-main';

        // Contract name / address
        const toName = call.to ? await fetchContractName(call.to) : null;

        if (call.to) {
            const contractSpan = document.createElement('span');
            contractSpan.className = 'contract-name';
            contractSpan.textContent = toName || call.to;
            if (toName) {
                contractSpan.title = call.to; // Show address on hover when name is displayed
            }
            mainLine.appendChild(contractSpan);
            mainLine.appendChild(createCopyIcon(call.to));
        } else if (call.type === 'CREATE' || call.type === 'CREATE2') {
            const contractSpan = document.createElement('span');
            contractSpan.className = 'contract-name';
            contractSpan.textContent = '[CREATE]';
            mainLine.appendChild(contractSpan);
        }

        // Function name and params
        if (call.input && call.input.length >= 10) {
            const selector = call.input.slice(0, 10);
            const signatures = await decodeSelector(selector);

            const sep = document.createElement('span');
            sep.className = 'call-separator';
            sep.textContent = '.';
            mainLine.appendChild(sep);

            const funcSpan = document.createElement('span');
            funcSpan.className = 'function-name';

            if (signatures.length > 0) {
                const parsed = parseSignature(signatures[0]);

                // Show function name with parameter types: balanceOf(address)
                const sigTypes = parsed.params.length > 0 ? `(${parsed.params.join(', ')})` : '()';
                funcSpan.textContent = `${parsed.name}${sigTypes}`;
                mainLine.appendChild(funcSpan);

                // Decoded params
                const decoded = decodeParams(call.input, parsed.params);
                if (decoded.length > 0) {
                    const paramsSpan = document.createElement('span');
                    paramsSpan.className = 'call-params';
                    paramsSpan.appendChild(document.createTextNode(' → '));

                    for (let i = 0; i < decoded.length; i++) {
                        const d = decoded[i];
                        const isAddr = d.type === 'address';
                        const isNum = d.type.startsWith('uint') || d.type.startsWith('int');

                        const valueSpan = document.createElement('span');
                        valueSpan.className = 'param-value';
                        valueSpan.title = d.value;

                        if (isAddr) {
                            valueSpan.classList.add('address');
                            // Try to get contract name for address params
                            const addrName = await fetchContractName(d.value);
                            if (addrName) {
                                valueSpan.textContent = addrName;
                                valueSpan.classList.add('named');
                            } else {
                                valueSpan.textContent = d.value;
                            }
                            paramsSpan.appendChild(valueSpan);
                            paramsSpan.appendChild(createCopyIcon(d.value));
                        } else if (isNum) {
                            valueSpan.classList.add('number');
                            valueSpan.textContent = d.value;
                            paramsSpan.appendChild(valueSpan);
                        } else if (d.isDynamic) {
                            valueSpan.classList.add('dynamic');
                            valueSpan.textContent = d.value;
                            paramsSpan.appendChild(valueSpan);
                        } else {
                            valueSpan.textContent = d.value;
                            paramsSpan.appendChild(valueSpan);
                        }

                        if (i < decoded.length - 1) {
                            paramsSpan.appendChild(document.createTextNode(', '));
                        }
                    }
                    mainLine.appendChild(paramsSpan);
                }
            } else {
                funcSpan.textContent = selector;
                funcSpan.style.color = 'var(--text-muted)';
                mainLine.appendChild(funcSpan);
            }
        } else {
            const sep = document.createElement('span');
            sep.className = 'call-separator';
            sep.textContent = '.';
            mainLine.appendChild(sep);

            const funcSpan = document.createElement('span');
            funcSpan.className = 'function-name';
            funcSpan.textContent = '(native transfer)';
            funcSpan.style.opacity = '0.6';
            mainLine.appendChild(funcSpan);
        }

        info.appendChild(mainLine);
        content.appendChild(info);

        // Meta (gas, value, error)
        const meta = document.createElement('div');
        meta.className = 'call-meta';

        const formattedValue = formatValue(call.value);
        if (formattedValue) {
            const valueSpan = document.createElement('span');
            valueSpan.className = 'call-value';
            valueSpan.textContent = formattedValue;
            meta.appendChild(valueSpan);
        }

        if (call.gasUsed) {
            const gasSpan = document.createElement('span');
            gasSpan.className = 'call-gas';
            gasSpan.textContent = `${formatGas(call.gasUsed)} gas`;
            meta.appendChild(gasSpan);
        }

        if (hasCallError(call)) {
            const errorBadge = document.createElement('span');
            errorBadge.className = 'call-error-badge';

            const callError = getCallError(call);

            // Try to decode revert reason from output
            let revertReason = call.revertReason;
            if (!revertReason && call.output && call.output !== '0x') {
                revertReason = await decodeCustomError(call.output);
            }

            if (revertReason && revertReason !== callError) {
                errorBadge.textContent = revertReason;
                errorBadge.title = callError;
            } else {
                errorBadge.textContent = callError;
            }
            meta.appendChild(errorBadge);
        }

        content.appendChild(meta);
        row.appendChild(content);
        node.appendChild(row);

        // Expandable details
        let detailsVisible = false;
        const details = document.createElement('div');
        details.className = 'call-details';
        details.style.display = 'none';
        details.style.setProperty('--indent-width', depth);

        if (call.input && call.input.length > 2) {
            const calldataWrapper = document.createElement('div');
            calldataWrapper.className = 'calldata-wrapper';

            const calldataLabel = document.createElement('span');
            calldataLabel.className = 'calldata-label';
            calldataLabel.textContent = 'Input: ';
            calldataWrapper.appendChild(calldataLabel);

            const calldataValue = document.createElement('span');
            calldataValue.className = 'calldata-value';
            calldataValue.textContent = call.input;
            calldataWrapper.appendChild(calldataValue);
            calldataWrapper.appendChild(createCopyIcon(call.input));

            details.appendChild(calldataWrapper);
        }

        if (call.output && call.output !== '0x') {
            const returnDiv = document.createElement('div');
            returnDiv.className = 'return-data';

            const returnLabel = document.createElement('span');
            returnLabel.className = 'return-label';
            returnLabel.textContent = 'Output: ';
            returnDiv.appendChild(returnLabel);

            const returnValue = document.createElement('span');
            returnValue.className = 'return-value';
            returnValue.textContent = call.output;
            returnDiv.appendChild(returnValue);
            returnDiv.appendChild(createCopyIcon(call.output));

            details.appendChild(returnDiv);
        }

        if (hasCallError(call)) {
            const errorDiv = document.createElement('div');
            errorDiv.className = 'error-message';

            const callError = getCallError(call);
            let revertReason = call.revertReason;
            if (!revertReason && call.output && call.output !== '0x') {
                revertReason = await decodeCustomError(call.output);
            }

            errorDiv.textContent = revertReason && revertReason !== callError
                ? `${callError}: ${revertReason}`
                : callError;
            details.appendChild(errorDiv);
        }

        if (details.children.length > 0) {
            node.appendChild(details);
        }

        // Row click to show details
        row.addEventListener('click', (e) => {
            if (e.target.closest('.toggle-btn') || e.target.closest('.copy-icon')) return;
            if (details.children.length > 0) {
                detailsVisible = !detailsVisible;
                details.style.display = detailsVisible ? 'block' : 'none';
            }
        });

        // Children
        if (hasChildren) {
            const childrenContainer = document.createElement('div');
            childrenContainer.className = 'call-children';

            for (let i = 0; i < call.calls.length; i++) {
                const isLast = i === call.calls.length - 1;
                const childGuides = [...parentGuides];

                // Add guide for current level
                if (!isRoot) {
                    childGuides.push(isLast ? 'empty' : 'line');
                }

                const childNode = await renderCall(call.calls[i], depth + 1, childGuides);
                childrenContainer.appendChild(childNode);
            }

            node.appendChild(childrenContainer);

            toggleBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const isCollapsed = childrenContainer.classList.toggle('collapsed');
                toggleBtn.textContent = isCollapsed ? '+' : '−';
            });
        }

        return node;
    }

    function setStatus(type, message) {
        elements.status.className = `status ${type}`;
        elements.status.textContent = message;
    }

    elements.expandAllBtn.addEventListener('click', () => {
        document.querySelectorAll('.call-children').forEach(el => {
            el.classList.remove('collapsed');
        });
        document.querySelectorAll('.toggle-btn').forEach(el => {
            if (el.textContent === '+') el.textContent = '−';
        });
    });

    elements.collapseAllBtn.addEventListener('click', () => {
        document.querySelectorAll('.call-children').forEach(el => {
            el.classList.add('collapsed');
        });
        document.querySelectorAll('.toggle-btn').forEach(el => {
            if (el.textContent === '−') el.textContent = '+';
        });
    });

    async function handleTrace() {
        const chainId = parseInt(elements.chainId.value, 10);
        const customRpc = elements.customRpc.value.trim();
        const txHash = elements.txHash.value.trim();

        if (isNaN(chainId) || chainId <= 0) {
            setStatus('error', 'Please enter a valid chain ID');
            return;
        }

        if (!/^0x[a-fA-F0-9]{64}$/.test(txHash)) {
            setStatus('error', 'Please enter a valid transaction hash (0x followed by 64 hex characters)');
            return;
        }

        elements.traceBtn.disabled = true;
        elements.traceOutput.classList.add('hidden');
        elements.traceTree.innerHTML = '';

        try {
            let trace, rpcUrl;

            setStatus('loading', 'Fetching chain data from chainlist.org...');
            const chains = await fetchChainData();

            currentChainId = chainId;
            currentExplorerUrl = getExplorerUrl(chains, chainId);

            if (customRpc) {
                setStatus('loading', `Tracing using custom RPC: ${new URL(customRpc).hostname}...`);
                trace = await traceTransaction(customRpc, txHash);
                rpcUrl = customRpc;
            } else {
                const result = await traceWithFallback(chainId, txHash, (msg) => {
                    setStatus('loading', msg);
                });
                trace = result.trace;
                rpcUrl = result.rpcUrl;
            }

            setStatus('loading', 'Fetching contract names and decoding signatures...');

            // Check for innermost revert first
            const innermostError = findInnermostError(trace);
            if (innermostError) {
                // Decode the revert reason
                let revertReason = innermostError.call.revertReason;
                if (!revertReason && innermostError.output && innermostError.output !== '0x') {
                    revertReason = await decodeCustomError(innermostError.output);
                }

                // Get contract name and address for the reverting call
                const revertingAddress = innermostError.call.to;
                const revertingContractName = revertingAddress
                    ? await fetchContractName(revertingAddress)
                    : null;

                // Create revert summary banner
                const revertBanner = document.createElement('div');
                revertBanner.className = 'revert-banner';

                const titleDiv = document.createElement('div');
                titleDiv.className = 'revert-title';
                titleDiv.textContent = 'Transaction Reverted';

                const reasonDiv = document.createElement('div');
                reasonDiv.className = 'revert-reason';
                reasonDiv.textContent = revertReason || innermostError.error;

                const locationDiv = document.createElement('div');
                locationDiv.className = 'revert-location';
                locationDiv.appendChild(document.createTextNode('in '));

                const contractSpan = document.createElement('span');
                contractSpan.className = 'revert-contract';
                if (revertingAddress) {
                    contractSpan.textContent = revertingContractName || revertingAddress;
                    if (revertingContractName) {
                        contractSpan.title = revertingAddress;
                    }
                    locationDiv.appendChild(contractSpan);
                    locationDiv.appendChild(createCopyIcon(revertingAddress));
                } else {
                    contractSpan.textContent = '[CREATE]';
                    locationDiv.appendChild(contractSpan);
                }

                revertBanner.appendChild(titleDiv);
                revertBanner.appendChild(reasonDiv);
                revertBanner.appendChild(locationDiv);
                elements.traceTree.appendChild(revertBanner);
            }

            const traceNode = await renderCall(trace, 0, []);

            elements.traceTree.appendChild(traceNode);
            elements.traceOutput.classList.remove('hidden');
            setStatus('success', `Trace completed using ${new URL(rpcUrl).hostname}`);
        } catch (error) {
            setStatus('error', error.message);
        } finally {
            elements.traceBtn.disabled = false;
        }
    }

    elements.traceBtn.addEventListener('click', handleTrace);

    elements.txHash.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
            handleTrace();
        }
    });

    elements.chainId.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
            elements.txHash.focus();
        }
    });
})();
