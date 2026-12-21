import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
const root=process.argv[2];
const {domainCatalog}=await import(pathToFileURL(join(root,'services/household-control/src/domain-runtime/catalog.ts')));
const tools=Object.fromEntries(domainCatalog.map(t=>[t.nativeName,{declaredName:t.name,capability:t.capability,effect:t.effect,schema:t.inputSchema}]));
process.stdout.write(JSON.stringify(tools));
