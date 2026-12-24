/**
 * The engine's large files, asked for by a script in the page's head
 * (`vite.config.ts`), before any other script has come: else they wait for
 * the app to be fetched and to run.
 * `webAssets.ts` takes the answers from here, and checks them as any other.
 *
 * Not a `<link rel="preload">`: Firefox and Safari's engine do not give such
 * an answer to a fetch that refuses redirects, and fetch the file twice.
 */

const FILES = ['index.json', 'oj_web.wasm', 'kinds.pack'];

/** How each of the engine's files is asked for: of the page's own origin, redirects refused, and never an old copy unasked. */
export const ASK = { credentials: 'same-origin', redirect: 'error', cache: 'no-cache' } as const;

type Asked = { __ojAsked?: Record<string, Promise<Response>> };

/** The script. It asks only on a page that runs its own engine (`pageEngine` in `coreSwitch.ts`). */
export const ASK_EARLY = `(()=>{const c=new URLSearchParams(location.search).get('core');if(c==='1'||(c!=='web'&&('__TAURI_INTERNALS__' in window||'__TAURI__' in window)))return;const a=window.__ojAsked={};for(const f of ${JSON.stringify(FILES)}){const u=new URL('/core-web/'+f,location.href).href;(a[u]=fetch(u,${JSON.stringify(ASK)})).catch(()=>{})}})()`;

/** What the script asked for at this address, once; asked again if that failed, or if it did not ask. */
export async function askedEarly(url: string): Promise<Response> {
    const asked = (globalThis as Asked).__ojAsked;
    const early = asked?.[url];
    if (early) delete asked[url];
    return (await early?.catch(() => undefined)) ?? fetch(url, ASK);
}
