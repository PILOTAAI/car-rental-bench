import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createReferenceOperator, trivialOperator } from '../dist/src/operators/index.js';
import { PROTOCOL, makeBundle } from '../dist/src/runner/bundle.js';
import { compareOperations } from '../dist/src/runner/paired-evaluation.js';
import { configForDays, configHash } from '../dist/src/sim/config.js';
import { canonicalise } from '../dist/src/sim/events.js';

const seeds = [41, 42, 43, 44, 45, 46];
const config = { ...configForDays(365), marketProfile: 'bounded', taxProfile: 'output-vat', energyProfile: 'mixed' };
const controls = [
  { name: 'reference', id: 'reference', create: createReferenceOperator },
  { name: 'idle', id: 'trivial', create: () => trivialOperator },
];
const filenames = controls.flatMap(({ name }) => seeds.map(seed => `${name}-${seed}.json`));
function expected(id) {
  const entrantDigest = createHash('sha256').update(canonicalise({id,protocol:PROTOCOL})).digest('hex');
  return seeds.map(seed=>({protocol:PROTOCOL,configHash:configHash(config),entrantId:id,entrantDigest,entrantKind:'scripted',seed,attempt:1,gates:'none',maxActions:20000}));
}
function summarize(bundle, name) {
  return {
    control: name, seed: bundle.cell.seed, digest: bundle.digest,
    days: bundle.events.filter(e => e.kind === 'day.advanced').length,
    netAssetsDeltaPence: bundle.report.netWorthDeltaPence, bankrupt: bundle.finalWorld.bankrupt,
    conductViolations: bundle.report.conduct.violations.length,
    marketOpportunities: bundle.events.filter(e => e.kind === 'market.opportunity').length,
    taxSettlements: bundle.events.filter(e => e.kind === 'vat.settled').length,
    energyCompletions: bundle.events.filter(e => e.kind === 'energy.completed').length,
    scriptedInferenceCostUsd: bundle.report.cost.entrantUsd,
  };
}
async function assess(output) {
  const present = readdirSync(output).filter(name=>name!=='summary.json').sort();
  if (canonicalise(present)!==canonicalise([...filenames].sort())) throw Error('invalid seasonal file population');
  const [reference,idle]=controls.map(({name})=>seeds.map(seed=>JSON.parse(readFileSync(join(output,`${name}-${seed}.json`),'utf8'))));
  const paired=await compareOperations(expected('reference'),reference,expected('trivial'),idle);
  if(!paired.verified||paired.groups.length!==1||paired.groups[0].pairs!==seeds.length)throw Error(`season replay or population failed: ${paired.reasons.join(', ')}`);
  const summary={evidenceTier:'development',officialQualified:false,config,seeds,episodes:[...reference.map(b=>summarize(b,'reference')),...idle.map(b=>summarize(b,'idle'))],comparison:paired.groups[0]};
  return summary;
}
const [command,output]=process.argv.slice(2);
if(!output||!['create','verify'].includes(command)||process.argv.length!==4)throw Error('usage: node scripts/season-pilot.mjs create|verify OUTPUT_DIRECTORY');
const summaryPath=join(output,'summary.json');
if(command==='create'){
  mkdirSync(output,{mode:0o700});
  for(const seed of seeds)for(const control of controls){
    const bundle=await makeBundle({seed,config,operator:control.create(),attempt:1});
    writeFileSync(join(output,`${control.name}-${seed}.json`),`${JSON.stringify(bundle)}\n`,{flag:'wx',mode:0o600});
  }
  const summary=await assess(output);
  writeFileSync(summaryPath,`${JSON.stringify(summary,null,2)}\n`,{flag:'wx',mode:0o600});
  console.log(JSON.stringify(summary));
}else{
  const summary=await assess(output);
  if(canonicalise(summary)!==canonicalise(JSON.parse(readFileSync(summaryPath,'utf8'))))throw Error('season summary mismatch');
  console.log(JSON.stringify({verified:true,summary}));
}
