// Markdown for Agents: su "/" chi chiede `Accept: text/markdown` riceve
// llms.txt come markdown. Tutte le altre richieste passano invariate.
export default async (request: Request) => {
  if (!(request.headers.get('accept') ?? '').includes('text/markdown')) return;
  const source = await fetch(new URL('/llms.txt', request.url));
  if (!source.ok) return;
  return new Response(await source.text(), {
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      'vary': 'Accept',
      'cache-control': 'public, max-age=0, must-revalidate',
    },
  });
};

export const config = { path: '/', onError: 'bypass' };
