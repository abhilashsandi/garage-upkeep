// Adds a screen to this team's repo: npm run page:new -- <module>.<name> --kind static|list|detail|form [options]
//   --title "Vehicles"            the page title (default: the name)
//   --nav "Vehicles"              add a menu entry with this label
//   --permission vehicles:read    who may open it
//   --field vehicles              the root field of the graph to read (list, detail)
//   --columns name,status         the fields to show (list, detail)
//   --mutation addVehicle         the mutation to run (form), with its input type --input AddVehicleInput
//   --fields vin,name             the form's fields (form)
// It writes the screen file and lists it in module.json. Then run npm run check and npm run publish:local.
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const [id, ...rest] = process.argv.slice(2);
const opt = (name, fallback) => (rest.includes(`--${name}`) ? rest[rest.indexOf(`--${name}`) + 1] : fallback);
if (!id || !/^[a-z][a-z0-9-]*\.[a-z0-9-]+$/.test(id)) {
  console.error('Say which screen to add, such as: npm run page:new -- upkeep.history --kind list --field serviceRequests --columns title,status');
  process.exit(1);
}
const [module, name] = id.split('.');
const kind = opt('kind', 'static');
const title = opt('title', name[0].toUpperCase() + name.slice(1));
const columns = opt('columns', 'name').split(',');
const field = opt('field');
const S = (p) => ({ $state: p });
const B = (p) => ({ $bindState: p });
const cap = (s) => s[0].toUpperCase() + s.slice(1);

const file = { id, title, ...(opt('permission') && { permission: opt('permission') }) };
const head = { type: 'Heading', props: { text: title } };

if (kind === 'static') {
  file.layout = { root: 'page', elements: { page: { type: 'Stack', props: { gap: 'md' }, children: ['head', 'text'] }, head, text: { type: 'Text', props: { text: 'Write what this page says.' } } } };
} else if (kind === 'list') {
  if (!field) throw new Error('A list needs --field, the root field of the graph that returns a page of rows.');
  file.params = { after: { type: 'text' } };
  file.query = `query ($after: String) { ${field}(first: 20, after: $after) { rows { id ${columns.join(' ')} } next } }`;
  file.layout = { root: 'page', elements: {
    page: { type: 'Stack', props: { gap: 'lg' }, children: ['head', 'table', 'pager'] }, head,
    table: { type: 'DataTable', props: { rows: S(`/${field}/rows`), columns: columns.map((c) => ({ field: c, label: cap(c) })) } },
    pager: { type: 'Pager', props: { next: S(`/${field}/next`) }, visible: S(`/${field}/next`) },
  } };
} else if (kind === 'detail') {
  if (!field) throw new Error('A detail page needs --field, the root field of the graph that returns one record by id.');
  file.params = { id: { type: 'id', required: true } };
  file.query = `query ($id: ID!) { ${field}(id: $id) { id ${columns.join(' ')} } }`;
  file.layout = { root: 'page', elements: {
    page: { type: 'Stack', props: { gap: 'lg' }, children: ['head', 'facts'] }, head: { type: 'Heading', props: { text: S(`/${field}/${columns[0]}`) } },
    facts: { type: 'Grid', props: { minWidth: 'narrow' }, children: columns.map((c) => `stat-${c}`) },
    ...Object.fromEntries(columns.map((c) => [`stat-${c}`, { type: 'Stat', props: { label: cap(c), value: S(`/${field}/${c}`) } }])),
  } };
} else if (kind === 'form') {
  const mutation = opt('mutation');
  const input = opt('input');
  const fields = opt('fields', 'name').split(',');
  if (!mutation || !input) throw new Error('A form needs --mutation and --input, the name of the mutation and of its input type.');
  file.actions = { save: { mutation: `mutation ($input: ${input}!) { ${mutation}(input: $input) { problems { field message } } }`, ...(opt('permission') && { permission: opt('permission') }), then: { message: 'Saved' } } };
  file.layout = { root: 'page', state: { form: Object.fromEntries(fields.map((f) => [f, ''])) }, elements: {
    page: { type: 'Stack', props: { gap: 'lg' }, children: ['head', 'form'] }, head,
    form: { type: 'Form', props: { submitLabel: 'Save' }, children: fields.map((f) => `field-${f}`), on: { submit: { action: 'submit', params: { name: 'save' } } } },
    ...Object.fromEntries(fields.map((f) => [`field-${f}`, { type: 'TextField', props: { name: f, label: cap(f), value: B(`/form/${f}`) } }])),
  } };
} else throw new Error(`Unknown kind "${kind}". Use static, list, detail or form.`);

const config = JSON.parse(readFileSync('garage.config.json', 'utf8'));
const dir = join(config.screens, readdirSync(config.screens, { withFileTypes: true }).some((d) => d.isDirectory()) ? module : '');
const target = join(dir, `${id}.json`);
if (existsSync(target)) throw new Error(`${target} already exists.`);
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, `${JSON.stringify(file, null, 2)}\n`);

// List it in the module file.
const moduleFile = config.modules.find((m) => JSON.parse(readFileSync(m, 'utf8')).id === module);
if (!moduleFile) throw new Error(`No module file for "${module}" in garage.config.json.`);
const m = JSON.parse(readFileSync(moduleFile, 'utf8'));
m.screens.push(id);
if (opt('nav')) m.nav.push({ label: opt('nav'), screen: id, ...(opt('permission') && { permission: opt('permission') }) });
writeFileSync(moduleFile, `${JSON.stringify(m, null, 2)}\n`);
console.log(`Wrote ${target} and listed it in ${moduleFile}. Next: npm run check, then npm run publish:local.`);
