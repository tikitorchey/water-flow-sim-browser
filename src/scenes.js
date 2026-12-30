// メニューの中身。実験室を足すときは、ページを作って DEV の該当する段に page と note を書く。

/** develop から main へマージするたびに上げる。package.json の version と同じ値にする */
export const VERSION = '0.0.11';

/** id はアドレスの # に入る（半角英数とハイフン）。page のないものは準備中として並ぶ */
export const TOP = [
  { id: 'garden', name: 'お庭', note: '6 m×4 mの庭に水源を置いて、1シム年のあいだ水と雨が土を削り、積もらせるのを眺める', page: 'garden.html' },
  { id: 'diorama', name: 'ジオラマ', note: '山に水源を置いて、谷や崖ができるのを眺める', page: 'diorama.html' },
];

export const DEV = [
  { id: 'water-lab', name: '水の実験室', note: '水の流れを、理論解と比べながら確かめる', page: 'lab.html' },
  { id: 'sediment-lab', name: '土砂の実験室', note: '砂利・砂・泥がどこに積もるかを、理論解や水槽実験と比べながら確かめる', page: 'sediment-lab.html' },
  { id: 'rock-lab', name: '岩の実験室', note: '砂利が岩を削り、平らな川底に滝が生まれるのを、理論や水槽実験と比べながら確かめる', page: 'rock-lab.html' },
  { id: 'slope-lab', name: '斜面・岸・雨の実験室', note: '大雨で崩れる崖、岸を削って分かれる川、雨が刻む山を、理論や実際の地形と比べながら確かめる', page: 'slope-lab.html' },
  { id: 'linked-lab', name: '水・土砂・岩・斜面・滝をつないだ実験室', note: '砂利が岩を削り、守り、谷の壁の足元をえぐって谷を広げる。硬い層の段は、宙に飛ぶ水が滝つぼを掘って垂直な滝になる。理論や実験と比べながら確かめる', page: 'linked-lab.html' },
  { id: 'range-lab', name: '山脈の実験室', note: '隆起する山地を雨と川が刻み、砂礫が山すそと海岸の平野に積もる。数十万年を粗いマスで回し、海面も動かせる', page: 'range-lab.html' },
  { id: 'detail-lab', name: '小さな地形の実験室', note: '滝つぼと甌穴が掘れる様子を、水槽実験や野外の実測と比べながら確かめる', page: 'detail-lab.html' },
];

/** # の値から、開く画面を決める。知らない値や準備中のものはメニューに戻す */
export function resolve(hash) {
  const id = hash.replace(/^#/, '');
  if (id === 'dev') return { view: 'dev' };
  for (const [parent, list] of [['top', TOP], ['dev', DEV]]) {
    const scene = list.find((s) => s.id === id && s.page);
    if (scene) return { view: 'scene', parent, scene };
  }
  return { view: 'top' };
}
