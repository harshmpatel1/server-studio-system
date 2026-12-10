const $ = id => document.getElementById(id);
const fields = 'id name address environment status updatedAt';
const dashboardQuery = `{ servers { ${fields} } activity { id action serverName at } hostMetrics { hostname cpu memory uptimeSeconds } }`;
const formatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const formatDate = value => formatter.format(new Date(value));
const label = value => value[0] + value.slice(1).toLowerCase();
let token = '';
let servers = [];
let selection;
let available = false;
let refreshVersion = 0;

async function api(query, variables, credential = token) {
  const headers = { 'Content-Type': 'application/json' };
  if (credential) headers.Authorization = 'Bearer ' + credential;
  const response = await fetch('/graphql', {
    method: 'POST', headers, body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(10000)
  });
  const payload = await response.json();
  if (!response.ok || payload.errors?.length) {
    const error = new Error(payload.errors?.[0]?.message || 'The GraphQL request failed.');
    error.status = response.status;
    throw error;
  }
  return payload.data;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function setMessage(node, message = '') {
  node.textContent = message;
  node.hidden = !message;
}

function renderServers() {
  const term = $('search').value.trim().toLowerCase();
  const status = $('filter').value.toUpperCase();
  const visible = servers.filter(server =>
    (!status || server.status === status) &&
    [server.name, server.address, server.environment].some(value => value.toLowerCase().includes(term))
  );
  const rows = visible.map(server => {
    const row = element('tr');
    for (let index = 0; index < 5; index++) row.insertCell();
    const [name, environment, state, updated, actions] = row.cells;
    name.append(element('strong', server.name), element('small', server.address));
    environment.textContent = label(server.environment);
    state.append(element('span', label(server.status), 'badge ' + server.status.toLowerCase()));
    updated.textContent = formatDate(server.updatedAt);
    for (const [caption, open] of [['Edit', openEditor], ['Remove', openRemoval]]) {
      const button = element('button', caption, 'secondary');
      button.type = 'button';
      button.disabled = !available;
      button.setAttribute('aria-label', caption + ' ' + server.name);
      button.addEventListener('click', () => open(server));
      actions.append(button);
    }
    return row;
  });
  $('servers').replaceChildren(...rows);
  setMessage($('empty'), rows.length ? '' : !available ? 'Inventory unavailable.' :
    servers.length ? 'No servers match your filters.' : 'No servers yet. Add a server to start tracking it.');
}

function renderMetrics({ hostname, cpu, memory, uptimeSeconds }) {
  $('hostname').textContent = hostname;
  $('cpu').textContent = cpu + '%';
  $('memory').textContent = memory + '%';
  const minutes = Math.floor(uptimeSeconds / 60);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  $('uptime').textContent = days ? days + 'd ' + hours + 'h' : hours + 'h ' + minutes % 60 + 'm';
  $('connection').textContent = 'Connected';
}

function renderDashboard(data) {
  available = true;
  $('add').disabled = false;
  setMessage($('feedback'));
  renderMetrics(data.hostMetrics);
  servers = data.servers;
  $('total').textContent = servers.length;
  for (const status of ['online', 'degraded', 'offline']) {
    $(status).textContent = servers.filter(server => server.status.toLowerCase() === status).length;
  }
  renderServers();
  const events = data.activity.slice(0, 15).map(event => {
    const item = element('li');
    const time = element('time', formatDate(event.at));
    time.dateTime = event.at;
    item.append(element('span', event.action + ' ' + event.serverName), time);
    return item;
  });
  $('events').replaceChildren(...(events.length ? events : [element('li', 'No activity yet.')]));
}

function disconnected(error) {
  available = false;
  $('add').disabled = true;
  $('connection').textContent = error.status === 401 ? 'Token required' : 'Disconnected';
  $('hostname').textContent = 'Host data unavailable';
  for (const id of ['cpu', 'memory', 'uptime', 'total', 'online', 'degraded', 'offline']) $(id).textContent = '—';
  servers = [];
  $('events').replaceChildren();
  renderServers();
  setMessage($('feedback'), error.status === 401 ? 'Open API access to enter your admin token.' : 'Unable to load the dashboard. Retrying automatically.');
}

async function refresh() {
  const version = ++refreshVersion;
  try {
    const data = await api(dashboardQuery);
    if (version === refreshVersion) renderDashboard(data);
  } catch (error) {
    if (version === refreshVersion) disconnected(error);
  }
}

function openDialog(id, form) {
  setMessage(form.querySelector('.form-error'));
  $(id).showModal();
}

function openEditor(server) {
  selection = server?.id;
  const form = $('server-form');
  form.reset();
  $('editor-title').textContent = server ? 'Edit server' : 'Add server';
  if (server) {
    for (const name of ['name', 'address', 'environment', 'status']) form.elements.namedItem(name).value = server[name];
  }
  openDialog('editor', form);
}

function openRemoval(server) {
  selection = server.id;
  $('remove-description').textContent = 'Remove ' + server.name + ' from the inventory?';
  openDialog('remove-dialog', $('remove-form'));
}

function onSubmit(id, action) {
  const form = $(id);
  const dialog = form.closest('dialog');
  const buttons = [...form.querySelectorAll('button')];
  let busy = false;
  dialog.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    buttons.forEach(button => { button.disabled = true; });
    const errorBox = form.querySelector('.form-error');
    setMessage(errorBox);
    try {
      await action(Object.fromEntries(new FormData(form)));
      dialog.close();
    } catch (error) {
      setMessage(errorBox, error.message);
    } finally {
      buttons.forEach(button => { button.disabled = false; });
      busy = false;
    }
  });
}

onSubmit('server-form', async input => {
  if (selection) {
    await api('mutation ($id: ID!, $input: ServerInput!) { updateServer(id: $id, input: $input) { id } }', { id: selection, input });
  } else {
    await api('mutation ($input: ServerInput!) { addServer(input: $input) { id } }', { input });
  }
  await refresh();
});
onSubmit('remove-form', async () => {
  await api('mutation ($id: ID!) { removeServer(id: $id) }', { id: selection });
  await refresh();
});
onSubmit('access-form', async values => {
  const credential = values.token.trim();
  const data = await api(dashboardQuery, {}, credential);
  refreshVersion++;
  token = credential;
  $('access-form').reset();
  renderDashboard(data);
});

$('add').addEventListener('click', () => openEditor());
$('access').addEventListener('click', () => openDialog('access-dialog', $('access-form')));
$('search').addEventListener('input', renderServers);
$('filter').addEventListener('change', renderServers);
for (const button of document.querySelectorAll('.cancel')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}

function updateNavigation() {
  for (const link of document.querySelectorAll('nav a')) {
    const active = link.hash === (location.hash || '#overview');
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
window.addEventListener('hashchange', updateNavigation);
updateNavigation();
await refresh();
setInterval(async () => {
  if (!available) return refresh();
  const version = refreshVersion;
  try {
    const data = await api('{ hostMetrics { hostname cpu memory uptimeSeconds } }');
    if (version === refreshVersion && available) renderMetrics(data.hostMetrics);
  } catch {
    if (version === refreshVersion) await refresh();
  }
}, 5000);
