// Records actual stdout/stderr timing; requires the local quick-start runtime.
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
const started=performance.now();
const events=[];
function output(text){events.push([(performance.now()-started)/1000,'o',text.replace(/\r?\n/g,'\r\n')]);process.stdout.write(text);}
output('$ npm run demo:hn -- --limit 3 --browser local\n');
const child=spawn('npm',['run','demo:hn','--','--limit','3','--browser','local'],{env:process.env,stdio:['ignore','pipe','pipe']});
child.stdout.on('data',chunk=>output(chunk.toString()));child.stderr.on('data',chunk=>output(chunk.toString()));
const code=await new Promise(resolve=>child.on('exit',resolve));
output(`\nProcess exited ${code}\n`);
if(code!==0)throw Error('Demo failed; recording was not saved');
await mkdir('docs/media',{recursive:true});
await writeFile('docs/media/hacker-news-quickstart.cast',[JSON.stringify({version:2,width:110,height:26,timestamp:Math.floor(Date.now()/1000),title:'Pixie: real Hacker News endpoint, local Chrome, no API keys'}),...events.map(e=>JSON.stringify(e))].join('\n')+'\n');
