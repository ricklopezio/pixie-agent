export const chapters = [
 ['Initialize','Your business. Your workspace.','Start with a project you own. Pixie scaffolds the model, workflows, tests, and deployment configuration.'],
 ['Connect','Bring your providers.','Choose the infrastructure behind your workflows. One recommended stack today, replaceable providers by design.'],
 ['Describe','Show Pixie the job.','Describe the process and define what a correct result looks like. The policy model becomes a shared contract.'],
 ['Review','A decision you can inspect.','Developer Studio connects the instruction, Jev’s proposed action, and the policy checks that allow it.'],
 ['Authenticate','You log in. Pixie waits.','During the first test, take control of the browser. Finish login and MFA, then return control to the workflow.'],
 ['Verify','Test it. Version it.','Verify the result, test the generated candidate, and save the authenticated session for subsequent runs.'],
 ['Publish','Your own infrastructure.','Publish the tested revision to your Supabase and Render accounts. Studio, APIs, and the worker share the same operation.'],
 ['Inspect','The result, with the receipts.','Inspect the structured result, source, verification checks, and execution history in Developer Studio.'],
 ['Use','Your agent can do the job.','Connect Claude or Codex. The published workflow reuses the authenticated session while the portal still accepts it.']
].map(([label,title,description],id)=>({id,label,title,description}));
export function advance(index, loggedIn){ if(index===4&&!loggedIn)return index; return Math.min(index+1,chapters.length-1); }
export const policy={policyType:'renters',status:'active',personalProperty:30000,personalLiability:100000,deductible:500,currency:'USD',source:'Lemonade · synthetic example'};
