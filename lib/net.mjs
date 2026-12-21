// Networks the engine can read. Every read runs inside one network context (AsyncLocalStorage),
// so rpc/facts/sources pick their endpoints from it without threading a parameter through every call.
import { AsyncLocalStorage } from 'node:async_hooks';

const list = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);

export const NETWORKS = {
  mainnet: {
    key: 'mainnet', id: 4663, name: 'Robinhood Chain',
    rpc: process.env.RPC_URL || 'https://rpc.mainnet.chain.robinhood.com',
    fallbacks: list(process.env.RPC_FALLBACKS ?? 'https://robinhood.drpc.org,https://4663.rpc.thirdweb.com'),
    explorer: 'https://robinhoodchain.blockscout.com',
    // the public mainnet explorer API sits behind Cloudflare: Blockscout PRO with a key only
    explorerApi: null,
    gecko: 'robinhood', goplus: true,
  },
  testnet: {
    key: 'testnet', id: 46630, name: 'Robinhood Chain Testnet',
    rpc: process.env.TESTNET_RPC_URL || 'https://rpc.testnet.chain.robinhood.com',
    fallbacks: list(process.env.TESTNET_RPC_FALLBACKS ?? 'https://robinhood-testnet.drpc.org'),
    explorer: 'https://explorer.testnet.chain.robinhood.com',
    // the testnet explorer's own v2 API answers without a key
    explorerApi: 'https://explorer.testnet.chain.robinhood.com/api/v2',
    gecko: null, goplus: false,
  },
};
export const BY_ID = Object.fromEntries(Object.values(NETWORKS).map((n) => [n.id, n]));

const als = new AsyncLocalStorage();
/** The network of the current read (mainnet outside any context). */
export const net = () => als.getStore() || NETWORKS.mainnet;
export const withNet = (key, fn) => als.run(NETWORKS[key] || NETWORKS.mainnet, fn);
/** 'testnet' | 'mainnet' from a query value; anything unknown is mainnet. */
export const netKey = (v) => (String(v || '').toLowerCase() === 'testnet' || String(v) === '46630' ? 'testnet' : 'mainnet');
