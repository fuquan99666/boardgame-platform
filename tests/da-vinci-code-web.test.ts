import test from 'node:test';
import assert from 'node:assert/strict';

class FakeNode {
  tagName: string;
  className = '';
  textContent = '';
  title = '';
  type = '';
  children: FakeNode[] = [];

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }

  replaceChildren(): void {
    this.children = [];
  }

  addEventListener(): void {}

  setAttribute(): void {}
}

(globalThis as Record<string, unknown>).document = {
  createElement: (tag: string) => new FakeNode(tag),
};

const { render } = await import('../src/games/da-vinci-code/web/da-vinci-code.js');

function baseView() {
  return {
    schema: 'da-vinci-code-v1',
    status: 'playing',
    turn: 'u1',
    turnName: '1',
    players: [
      {
        userId: 'u1',
        name: '1',
        seat: 0,
        hidden: 1,
        eliminated: false,
        tiles: [
          { id: 't1', revealed: false, face: { kind: 'number', color: 'black', value: 3 } },
          { id: 't2', revealed: true, face: { kind: 'number', color: 'white', value: 5 } },
        ],
      },
      {
        userId: 'u2',
        name: '2',
        seat: 1,
        hidden: 1,
        eliminated: false,
        tiles: [
          { id: 't3', revealed: false, face: { kind: 'number', color: 'white', value: 7 } },
        ],
      },
    ],
    poolCount: 5,
    drawnTileId: null,
    guessesThisTurn: 0,
    mustGuess: false,
    lastGuess: null,
    log: [],
  };
}

function collect(root: FakeNode): FakeNode[] {
  const out: FakeNode[] = [];
  const walk = (node: FakeNode) => {
    out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

function renderView(view: Record<string, unknown>) {
  const root = new FakeNode('div');
  render(root as unknown as HTMLElement, { view, onAction: () => {} });
  return collect(root);
}

function hasClass(node: FakeNode, name: string): boolean {
  return node.className.split(/\s+/).includes(name);
}

test('spectator view renders every face and the revealed badge', () => {
  const nodes = renderView({ ...baseView(), you: null, youAreSpectator: true, awaitingReveal: null });
  assert.equal(nodes.filter((node) => hasClass(node, 'dvc-tile')).length, 3);
  assert.deepEqual(
    nodes.filter((node) => hasClass(node, 'dvc-face')).map((node) => node.textContent),
    ['3', '5', '7'],
  );
  assert.equal(
    nodes.find((node) => hasClass(node, 'dvc-revealed-tag'))?.textContent,
    '公开',
  );
  assert.match(
    nodes.find((node) => hasClass(node, 'dvc-hint'))?.textContent ?? '',
    /观战模式/,
  );
});

test('spectator view survives an awaitingReveal turn without throwing', () => {
  const nodes = renderView({ ...baseView(), you: null, youAreSpectator: true, awaitingReveal: 'u1' });
  assert.equal(nodes.filter((node) => hasClass(node, 'dvc-tile')).length, 3);
  assert.match(
    nodes.find((node) => hasClass(node, 'dvc-hint'))?.textContent ?? '',
    /1 猜错了/,
  );
});

test('the revealing player still gets reveal buttons', () => {
  const nodes = renderView({
    ...baseView(),
    you: { userId: 'u1', seat: 0 },
    youAreSpectator: false,
    awaitingReveal: 'u1',
  });
  assert.equal(
    nodes.filter((node) => node.tagName === 'BUTTON' && node.textContent.includes('翻开')).length,
    1,
  );
});
