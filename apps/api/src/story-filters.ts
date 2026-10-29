/** Filter a verified story snapshot; never mutate its stored evidence or rerun the browser. */
export function filterStoryResult(body: Record<string, unknown>, query: Record<string, unknown>) {
  if (!Object.keys(query).length) return { status: 200, body };
  const fail = (error: string) => ({ status: 400, body: { error } });
  if (Object.keys(query).some(k => !['q', 'domain', 'limit'].includes(k))) return fail('Supported filters: q, domain, limit');
  for (const key of ['q', 'domain', 'limit']) {
    if (query[key] !== undefined && typeof query[key] !== 'string') return fail(`${key} must be a single string`);
  }
  const q = String(query.q ?? '').trim().toLowerCase();
  const domain = String(query.domain ?? '').trim().toLowerCase();
  if (q.length > 200) return fail('q must be at most 200 characters');
  if (domain && !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(domain)) return fail('domain must be a hostname, without a scheme or path');
  const limit = query.limit === undefined ? 100 : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return fail('limit must be an integer from 1 to 100');
  const data = body.data as Record<string, unknown> | undefined;
  if (!Array.isArray(data?.stories)) return fail('Story filters require a stories list');
  const stories = data.stories as { text: string; fields?: { url?: string } }[];
  const matching = stories.filter(story => {
    if (q && !story.text.toLowerCase().includes(q)) return false;
    if (!domain) return true;
    try { const host = new URL(story.fields?.url ?? '', 'https://news.ycombinator.com').hostname.toLowerCase(); return host === domain || host.endsWith('.' + domain); }
    catch { return false; }
  });
  return { status: 200, body: { ...body, data: { ...data, stories: matching.slice(0, limit) }, filter: { q, domain, limit, sourceCount: stories.length, matchedCount: matching.length, returnedCount: Math.min(matching.length, limit), checksApplyTo: 'unfiltered snapshot' } } };
}
export const storyFilterParameters = [
  {name:'q',in:'query',required:false,schema:{type:'string',maxLength:200},description:'Case-insensitive title substring in the verified stories snapshot.'},
  {name:'domain',in:'query',required:false,schema:{type:'string'},description:'Exact hostname or its subdomains. Relative HN links resolve against news.ycombinator.com.'},
  {name:'limit',in:'query',required:false,schema:{type:'integer',minimum:1,maximum:100},description:'Maximum stories returned after filtering; preserves page order.'}
];
