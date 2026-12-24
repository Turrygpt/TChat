const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(process.env.TCHAT_TEST_MAIN || path.join(__dirname, '..', 'main.js'), 'utf8');

function harness() {
  const state = vm.createContext({
    crypto: require('node:crypto'),
    streamWidgets: [], donationAlertsToken: 'isolated-test', donationAlertsBootstrapped: false,
    donationAlertsIds: new Set(), donationAlertsState: { donations: [] }, alertQueue: [],
    broadcastDonationAlertsState() {}, alerts: [], console,
    enqueueDonationAlert(donation) { state.alerts.push(donation); },
  });
  for (const name of ['normalizeDonationGiveawayParticipant', 'normalizeDonationGiveawayWidget', 'getDonationGiveawayWidget', 'finishDonationGiveaway', 'chooseGiveawayWinners', 'appendDonationGiveawayParticipant', 'changeDonationGiveawayParticipant', 'registerDonationGiveawayDonor', 'normalizeDonationAlert', 'syncDonationAlerts']) {
    const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
    const end = source.indexOf('\n}', start) + 2;
    assert.ok(start >= 0 && end > start, name);
    vm.runInContext(source.slice(start, end), state);
  }
  vm.runInContext(`
    function getStreamWidgetsPayload() {
      return { items: streamWidgets };
    }
    function updateStreamWidget(id, patch) {
      streamWidgets = streamWidgets.map(widget => widget.id === id
        ? normalizeDonationGiveawayWidget({ ...widget, ...patch }) : widget);
      return getStreamWidgetsPayload();
    }
    streamWidgets = [normalizeDonationGiveawayWidget({
      id: 'october', type: 'donation-giveaway', enabled: true, status: 'running',
      startedAt: '2026-10-05T15:16:32.418Z', participants: [],
    })];
  `, state);
  state.rows = [];
  state.fetch = async () => ({ ok: true, json: async () => ({ data: state.rows }) });
  return state;
}

test('first DonationAlerts sync recovers donors since start without replaying alerts', async () => {
  const state = harness();
  state.rows = [
    { id: 'old', username: 'До розыгрыша', created_at: '2026-10-04T18:00:00Z' },
    { id: 'new', username: 'Первый', created_at: '2026-10-06T18:00:00Z' },
    { id: 'another-payment', username: ' первый ', created_at: '2026-10-07T18:00:00Z' },
    { id: 'new', username: 'Первый', created_at: '2026-10-06T18:00:00Z' },
  ];
  await vm.runInContext('syncDonationAlerts()', state);
  assert.equal(state.streamWidgets[0].participants.length, 2);
  assert.equal(state.streamWidgets[0].participants[0].user, 'Первый');
  assert.equal(state.alerts.length, 0);
  await vm.runInContext('syncDonationAlerts()', state);
  assert.equal(state.streamWidgets[0].participants.length, 2);
  state.rows.unshift({ id: 'live', username: 'Новый', created_at: '2026-10-09T18:00:00Z' });
  await vm.runInContext('syncDonationAlerts()', state);
  assert.equal(state.streamWidgets[0].participants.length, 3);
  assert.equal(state.alerts.length, 1);
});

test('renames and individual removals survive replay and reload', async () => {
  const state = harness();
  state.rows = [
    { id: 'shared', username: 'Зритель', created_at: '2026-10-06T18:00:00Z' },
    { id: 'second', username: 'Зритель', created_at: '2026-10-06T18:01:00Z' },
  ];
  await vm.runInContext('syncDonationAlerts()', state);
  vm.runInContext(`
    registerDonationGiveawayDonor({ id: 'shared', username: 'Зритель', source: 'donatepay' });
    const [first, second] = streamWidgets[0].participants;
    changeDonationGiveawayParticipant({ id: 'october', key: first.key, nickname: 'Новый ник' });
    changeDonationGiveawayParticipant({ id: 'october', key: second.key, nickname: null });
    streamWidgets = JSON.parse(JSON.stringify(streamWidgets)).map(normalizeDonationGiveawayWidget);
  `, state);
  await vm.runInContext('syncDonationAlerts()', state);
  vm.runInContext("registerDonationGiveawayDonor({ id: 'shared', username: 'Зритель', source: 'donatepay' })", state);
  assert.deepEqual(Array.from(state.streamWidgets[0].participants, p => p.user), ['Новый ник', 'Зритель']);
});

test('legacy rows can be removed before their payment IDs are recovered', async () => {
  const state = harness();
  vm.runInContext(`
    streamWidgets[0] = normalizeDonationGiveawayWidget({
      ...streamWidgets[0], participants: [{ user: 'Старый ник', joinedAt: '2026-10-06T18:01:00Z' }],
    });
    changeDonationGiveawayParticipant({ id: 'october', key: 'старый ник', nickname: null });
  `, state);
  state.rows = [
    { id: 'new', username: 'Старый ник', created_at: '2026-10-06T18:02:00Z' },
    { id: 'old', username: 'Старый ник', created_at: '2026-10-06T18:00:00Z' },
  ];
  await vm.runInContext('syncDonationAlerts()', state);
  assert.equal(state.streamWidgets[0].participants.length, 1);
  assert.match(state.streamWidgets[0].participants[0].donationRef, /"new"/);
});

test('DonatePay restores successful transactions without playing alerts and deduplicates socket delivery', async () => {
  const state = harness();
  const history = [
    { id: 10, status: 'success', sum: 100, vars: '{"name":"Зритель"}', created_at: '2026-10-06 18:00:00' },
    { id: 11, status: 'cancel', sum: 100, name: 'Отмена', created_at: '2026-10-06 18:01:00' },
  ];
  const donatePay = vm.createContext({
    require, module: {}, console, URLSearchParams, AbortSignal,
    fetch: async () => ({ ok: true, json: async () => ({ data: history }) }),
    onHistory: (donation) => state.registerDonationGiveawayDonor(donation, { fromHistory: true }),
    onLive: (donation) => {
      state.alerts.push(donation);
      state.registerDonationGiveawayDonor(donation);
    },
  });
  const donatePaySource = fs.readFileSync(path.join(__dirname, '../src/donatepay.js'), 'utf8');
  vm.runInContext(donatePaySource, donatePay);
  await vm.runInContext(`
    config.apiKey = 'test';
    onDonationHistory = onHistory;
    onDonation = onLive;
    primeSeen();
  `, donatePay);
  assert.equal(state.alerts.length, 0);
  vm.runInContext(`
    handleDonation({ id: 500, transaction_id: 10, name: 'Зритель', sum: 100 });
    handleDonation({ id: 501, transaction_id: 12, name: 'Зритель', sum: 100 });
  `, donatePay);
  assert.deepEqual(Array.from(state.streamWidgets[0].participants, p => p.user), ['Зритель', 'Зритель']);
  assert.deepEqual(state.alerts.map((donation) => donation.id), ['12']);
});

test('live donation, manual entry, pause, hidden collection and persisted roster', () => {
  const state = harness();
  vm.runInContext(`
    registerDonationGiveawayDonor({username:'Донатер'});
    registerDonationGiveawayDonor({username:' донатер '});
    registerDonationGiveawayDonor({username:'Тест',isTest:true});
    registerDonationGiveawayDonor({username:' '});
    appendDonationGiveawayParticipant('october','Вручную','manual');
    streamWidgets[0].status='paused';
    registerDonationGiveawayDonor({username:'Пауза'});
    streamWidgets[0].status='running'; streamWidgets[0].enabled=false;
    registerDonationGiveawayDonor({username:'Скрыт'});
    streamWidgets=JSON.parse(JSON.stringify(streamWidgets)).map(normalizeDonationGiveawayWidget);
  `, state);
  assert.deepEqual(Array.from(state.streamWidgets[0].participants, p => p.user), ['Донатер', 'Вручную', 'Скрыт']);
  assert.equal(state.streamWidgets[0].participants[1].source, 'manual');
});

test('draw picks one unique participant, freezes the roster and persists the same winner', () => {
  const state = harness();
  const result = vm.runInContext(`
    registerDonationGiveawayDonor({username:'Донатер'});
    appendDonationGiveawayParticipant('october',' донатер ','manual');
    appendDonationGiveawayParticipant('october','Вручную','manual');
    finishDonationGiveaway('october');
    const winner = streamWidgets[0].winner;
    const reveal = streamWidgets[0].revealId;
    registerDonationGiveawayDonor({username:'Поздний донат'});
    appendDonationGiveawayParticipant('october','Поздний ник','manual');
    streamWidgets = JSON.parse(JSON.stringify(streamWidgets)).map(normalizeDonationGiveawayWidget);
    finishDonationGiveaway('october');
    ({ winner, reveal });
  `, state);
  const [widget] = state.streamWidgets;
  assert.equal(widget.status, 'finished');
  assert.equal(widget.participants.length, 2);
  assert.ok(widget.participants.some((participant) => participant.key === result.winner.key));
  assert.equal(widget.winner.user, result.winner.user);
  assert.equal(widget.revealId, result.reveal);
});

test('an empty draw remains open', () => {
  const state = harness();
  assert.throws(() => vm.runInContext("finishDonationGiveaway('october')", state), /хотя бы одного/);
  assert.equal(state.streamWidgets[0].status, 'running');
});

test('DonationAlerts timestamps without an offset are UTC and include the opening second', async () => {
  const state = harness();
  state.rows = [
    { id: 'before', username: 'До старта', created_at: '2026-10-05 15:16:31' },
    { id: 'opening', username: 'В секунду старта', created_at: '2026-10-05 15:16:32' },
    { id: 'after', username: 'После старта', created_at: '2026-10-05 15:16:33' },
    { id: 'offset', username: 'С часовым поясом', created_at: '2026-10-05T18:16:34+03:00' },
    { id: 'unknown', username: 'Без даты' },
  ];
  await vm.runInContext('syncDonationAlerts()', state);
  assert.deepEqual(Array.from(state.streamWidgets[0].participants, p => p.user),
    ['В секунду старта', 'После старта', 'С часовым поясом']);
});
