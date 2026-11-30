import { strategyDisplayName } from '../ge-strategies-info.ts';
import { GE_TRAINING_LOG } from '../ge-training-log.ts';
import { h } from '../ui/dom.ts';

const dateFormat = new Intl.DateTimeFormat('en', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

export function makeTrainingLog(): HTMLElement {
  const section = h('section', 'dl-training');
  const header = h('header', 'dj-card-head');
  const title = h('h2', '', 'Training results');
  title.id = 'dl-training-h';
  header.append(title);
  section.setAttribute('aria-labelledby', title.id);

  const table = h('table', 'dl-training-table');
  table.setAttribute('aria-labelledby', title.id);
  const headings = table.createTHead().insertRow();
  for (const label of ['Bot version', 'Date', 'Format', 'Rounds', 'Results', 'Note']) {
    const column = h('th', '', label);
    column.scope = 'col';
    headings.append(column);
  }

  const rows = table.createTBody();
  for (const batch of [...GE_TRAINING_LOG].reverse()) {
    const row = rows.insertRow();
    const version = h('th', 'dl-training-version', `v${batch.version}`);
    version.scope = 'row';
    if (batch.pr !== undefined) {
      const link = h('a', '', `#${batch.pr}`);
      link.href = `https://github.com/todd-g/longcouch/pull/${batch.pr}`;
      version.append(' ', link);
    }
    if (batch.label) version.append(h('span', 'dl-training-batch', batch.label));
    row.append(version);

    const date = row.insertCell();
    if (batch.date) {
      const time = h('time', '', dateFormat.format(new Date(batch.date)));
      time.dateTime = batch.date;
      date.append(time);
    }
    row.insertCell().textContent = `${batch.players}-player${batch.players === 4 ? ' FFA' : ''} · ${batch.map}`;
    const rounds = row.insertCell();
    rounds.append(
      String(batch.rounds),
      h('span', 'dl-training-rounds-label', batch.rounds === 1 ? ' round' : ' rounds'),
    );

    const results = row.insertCell();
    const groups = h('div', 'dl-training-results');
    for (const result of batch.results) {
      const group = h('div');
      if (result.pairing) group.append(h('div', 'dl-training-pairing', result.pairing));
      const list = h('ul', 'dl-training-scores');
      const scores =
        'levels' in result
          ? result.levels.map(([level, wins, kills]) => [level.toUpperCase(), wins, kills] as const)
          : result.scores.map(
              ([strategy, wins, kills, seat]) =>
                [
                  seat ? `${strategyDisplayName(strategy)} (${seat})` : strategyDisplayName(strategy),
                  wins,
                  kills,
                ] as const,
            );
      for (const [name, wins, kills] of scores) {
        const score = h('li');
        score.append(
          h('span', '', name),
          h('span', '', wins === undefined ? '' : `${wins} ${wins === 1 ? 'win' : 'wins'}`),
          h('span', '', kills === undefined ? '' : `${kills} ${kills === 1 ? 'kill' : 'kills'}`),
        );
        list.append(score);
      }
      group.append(list);
      groups.append(group);
    }
    results.append(groups);
    const note = row.insertCell();
    note.className = 'dl-training-note';
    note.textContent = batch.note;
  }

  section.append(header, table);
  return section;
}
