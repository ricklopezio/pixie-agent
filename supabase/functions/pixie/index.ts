import { createProxy } from './proxy.ts';
Deno.serve(createProxy(name => Deno.env.get(name)));
