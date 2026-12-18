import { decodeDemon, type D2Character } from './d2s';

// Hand-translated display labels, indexed by base MonStats hcIdx (skip Expansion).
// Ranges leave unused and placeholder rows unnamed.
const monsters = new Map<number, string>();
function names(first: number, labels: string) {
  labels.split(' ').forEach((label, i) => monsters.set(first + i, label));
}
names(0, '骷髅 复生者 骸骨战士 燃烧死者 恐怖骷髅 僵尸 饥饿死者 食尸鬼 溺亡尸体 瘟疫传播者');
names(10, '受折磨者 污秽怪 畸形怪 毁容怪 被诅咒者 腐鸦 血鹰 黑色猛禽 云中潜猎者');
names(19, '沉沦魔 利刃魔 小恶魔 黑暗魔 扭曲沉沦魔 蛮兽 雪人 粉碎者 哀嚎兽 巨兽');
names(29, '沙漠掠夺者 劫掠者 入侵者 异教徒 袭击者');
names(38, '鬼魂 怨灵 幽魂 幻影 黑影 黑暗猎人 邪恶猎人 黑暗潜行者 黑色罗格 血肉猎人');
names(48, '沙丘兽 岩居兽 丛林猎人 末日猿 神殿守卫 月亮一族 黑夜一族 鲜血一族 地狱一族 死亡一族');
names(58, '沉沦魔萨满 利刃魔萨满 小恶魔萨满 黑暗魔萨满 扭曲魔萨满 硬毛老鼠 尖刺怪 荆棘兽 剃刀脊兽 丛林刺猬');
names(68, '沙虫 岩虫 吞噬者 巨型七鳃鳗 世界杀手 古墓蝮蛇 利爪蝮蛇 火蜥蜴 深坑蝮蛇 蛇法师');
names(78, '沙地跳跃者 洞穴跳跃者 墓穴爬行者 树丛潜伏者 刀锋坑魔 女猎手 剑齿猫 夜虎 地狱猫');
names(87, '瘙痒虫 黑蝗虫 瘟疫虫 地狱虫群 粪甲虫 沙地战士 圣甲虫 钢铁象甲 白化蟑螂');
names(96, '干尸 腐尸 木乃伊 防腐死尸 死尸 空洞者 守护者 解开者 赫拉迪姆古人 解开者');
names(110, '食腐鸟 不死食腐鸟 地狱秃鹰 有翼梦魇 吸血虫 吮食者 血钩 血翼 幽暗之魂 沼泽幽灵 燃烧之魂 黑色灵魂');
names(122, '巨蛛 沙地猎蛛 毒丝蜘蛛 火焰蜘蛛 蜘蛛法师 荆棘巨兽 棘刺巨兽 鞭笞者 尖刺拳');
names(131, '食尸鬼之王 暗夜领主 黑暗领主 鲜血领主 放逐者 沙漠之翼 恶魔蝙蝠 暗影蝙蝠 嗜血蝙蝠 黑暗使魔');
names(141, '鼠人 鬼娃 剥皮者 灵魂杀手 冥河娃娃 迪卡德·凯恩 基德 阿卡拉');
names(150, '卡夏');
names(154, '恰西 瓦瑞夫 安达利尔');
names(160, '黑暗游侠 邪恶弓箭手 黑暗弓箭手 黑色弓箭手 血肉弓箭手 黑暗女矛兵 邪恶长枪兵 黑暗长枪兵 黑色长枪兵 血肉长枪兵');
names(170, '骷髅弓箭手 复生弓箭手 骸骨弓箭手 燃烧死者弓箭手 恐怖弓箭手 瓦瑞夫 阿特玛 卓格南 法拉');
names(180, '沙虫幼体 岩虫幼体 吞噬者幼体 巨型七鳃鳗幼体 世界杀手幼体');
names(186, '巨锤兽 巨腹兽 重击者 乌达尔兽 沙虫卵 岩虫卵 吞噬者卵 巨型七鳃鳗卵 世界杀手卵');
names(198, '格雷兹 艾吉斯 格吉拉 杰海因 雷山德');
names(206, '腐鸦巢 血鹰巢 黑秃鹰巢 云中潜猎者巢 马席夫 都瑞尔 不死鼠人 不死鬼娃 不死剥皮者 不死灵魂杀手 不死冥河娃娃');
names(227, '蛆虫 木乃伊生成器 罗达门特');
names(234, '飞舞弯刀 萨卡兰姆教徒 信徒 狂信者 教堂司事 领唱者 大祭司 大祭司 墨菲斯托 迪亚波罗 迪卡德·凯恩 迪卡德·凯恩 迪卡德·凯恩');
names(247, '沼泽居民 泥潭怪 黏液王子 召唤者 泰瑞尔 艾席拉 赫拉铁力 艾柯 奥玛斯 衣卒尔 海尔布');
names(258, '水中窥视者 河流潜伏者 冥河窥视者 水中窥视者 河流潜伏者 冥河窥视者 马席夫 迪卡德·凯恩 弗拉维 血鸦');
names(270, '罗格斥候 罗格');
names(273, '石像鬼陷阱 复生法师 骸骨法师 燃烧死者法师 恐怖法师 鼠人萨满 鬼娃萨满 剥皮者萨满 灵魂杀手萨满 冥河娃娃萨满');
names(283, '幼虫 沙虫女王 岩虫女王 吞噬者女王 巨型七鳃鳗女王 世界杀手女王 黏土魔像 鲜血魔像 钢铁魔像 火焰魔像');
names(295, '夜间劫掠者');
names(297, '娜塔亚 血肉产卵者 冥河巫婆 畸形母体 血肉兽 冥河犬 畸形幼虫 摸索者 绞杀者 风暴施法者');
names(307, '肥胖怪 喷尸怪 巨口恶魔 末日骑士 深渊骑士 遗忘骑士 硬毛熊 尖刺巨人 荆棘蛮兽 剃刀兽 巨型刺猬');
names(326, '陷阱 陷阱 陷阱 陷阱 陷阱 凯兰');
names(333, '迪亚波罗 吸血虫巢 吮食者巢 血钩巢 血翼巢 沙漠佣兵');
names(340, '骨牢 骨牢 骨牢 骨牢');
names(345, '议会成员 议会成员 议会成员');
names(348, '炮塔 炮塔 炮塔 九头海蛇 九头海蛇 九头海蛇 陷阱');
names(356, '诱饵 女武神');
names(359, '铁狼');
names(360, '巴洛克 深渊领主 毒液领主 骷髅 骷髅法师 格里斯瓦德 强制之球 泰瑞尔 黑暗流浪者 陷阱');
names(371, '闪电尖塔 火焰塔 投石手 长矛猫 夜间投石手 地狱投石手');
names(379, '复生法师 骸骨法师 死亡法师 恐怖法师 复生法师 骸骨法师 燃烧死者法师 恐怖法师 复生法师 骸骨法师 燃烧死者法师 恐怖法师 地狱奶牛');
names(392, '彩绘玻璃窗 彩绘玻璃窗');
names(394, '长矛猫 夜间投石手 鼠人 鬼娃 剥皮者 灵魂杀手 冥河娃娃');
names(402, '铁匠 被囚禁的灵魂 被囚禁的灵魂 贾梅拉 衣卒尔 鼠人 马拉凯 铁匠海法斯特');
names(410, '毁灭之波 电能弹守卫 雷光守卫 刀刃陷阱 隐形宠物 地狱火守卫 亡者守卫 影子战士 影子大师 乌鸦');
names(420, '灵狼 狂狼 棘灵 狼獾之心 橡木智者 剧毒花藤 食尸藤 太阳藤 灰熊 鹰 狼 熊');
names(432, '路障门 路障门 牢门 路障塔 腐行者 复活尸群 游荡死者 邪恶尸体 腐化战士');
names(441, '攻城兽 粉碎兽 浴血兽 血腥兽 恶魔战马 雪地游荡者 憎恶兽 寒霜兽 冰封深渊 沉沦魔狼骑兵 利刃魔狼骑兵 小恶魔狼骑兵');
names(453, '仆从 屠杀者 冰野猪 火野猪 地狱爪牙 寒冰爪牙 高阶地狱爪牙 高阶寒冰爪牙');
names(461, '狂热仆从 狂暴屠杀者 自爆冰野猪 自爆火野猪 狂乱地狱爪牙 狂乱寒冰爪牙 疯狂地狱爪牙 疯狂寒冰爪牙');
names(469, '魅魔 邪恶诱惑者 冥河妖女 地狱诱惑者 鲜血诱惑者 女妖 邪恶女巫 冥河复仇者 鲜血女巫 地狱女巫');
names(479, '监工 鞭笞者 督军 鲜血首领 地狱鞭笞者');
names(484, '恶魔传送门 恶魔传送门 恶魔传送门 恶魔传送门 恶魔传送门 恶魔传送门 恶魔传送门 恶魔传送门');
names(492, '恶魔小鬼 恶魔无赖 恶魔妖精 恶魔诡术师 恶魔精灵 投石车 投石车 投石车 投石车');
names(501, '冰冻爬行者 冰冻恐魔 冰冻灾星 冰冻恐兽 冰冻灼烧者 月亮之王 夜之王 鲜血之王 地狱之王 死神之王');
names(511, '拉苏克 安雅 马拉 尼拉塞克 夸尔凯克');
names(516, '投石车 投石车 投石车 投石车');
names(520, '迪卡德·凯恩 泰瑞尔 野蛮人战士 野蛮人战士 路障 路障 尼拉塞克 安雅 邪恶小屋');
names(529, '死亡重击者 死亡斗士 死亡斩杀者 死亡狂战士 死亡旅长 囚犯 城镇守卫 城镇守卫');
names(537, '先祖雕像 先祖雕像 先祖雕像 塔力克 马道克 科力克 巴尔 巴尔 巴尔');
names(546, '腐烂污染者 腐臭污染者 腐败污染者 邪恶污染者 地狱污染者 痛苦之虫 苦难之虫 折磨之虫 恐惧之虫 毁灭之虫');
names(556, '兔子 议会成员 毒液领主 巴尔 野蛮人 野蛮人 巴尔的触手 巴尔的触手 巴尔的触手 巴尔的触手 巴尔的触手');
names(567, '受伤的野蛮人 受伤的野蛮人 受伤的野蛮人 巴尔分身 毁灭的仆从 毁灭的仆从 毁灭的仆从');
names(574, '世界之石效果');
function aliases(first: number, rows: number[]) {
  rows.forEach((row, i) => monsters.set(first + i, monsters.get(row)!));
}
aliases(575, [173,172,173,171,174,10,11,12,13,14,53,54,56,55,57,15,16,17,18,74,76,75,73,77,30]);
aliases(600, [32,29,31,33,529,63,64,66,110,127,373,373,373,161,162,166,167,168,186,188,274,276,274,277,275]);
aliases(625, [277,277,83,84,79,80,38,39,40,469,472,474,478,475,118,121,120,20,21,22,59,60,61,2,1]);
aliases(650, [138,137,506,509,93,94,143,145,144,143,145,144,280,282,281,52,52,102,103,104,104,237,237,240,240]);
aliases(675, [300,298,303,301,72,184,194,454,457,459,122,360,361,492,495,216,215,305,306,309,134,131,133,439,310]);
aliases(700, [310,312,312,100,242,243,256]);
names(707, '莉莉丝 都瑞尔 巴尔 邪恶小屋');
aliases(712, [361,312,495,90,72,122,94,472,475,47,162,168,483,1,174,276,277,275,277,133,40,120]);
aliases(735, [391,9]);
aliases(739, [462,465,467]);

const overrides = new Map([[363, '毒液领主']]);
export function monsterName(row: number) {
  if (row >= 348 && row <= 362) return `名称未验证（编号 ${row}）`;
  return overrides.get(row) ?? monsters.get(row >= 363 ? row - 1 : row) ?? `未知怪物（编号 ${row}）`;
}

export const affixNames = [
  '无','随机名称','生命倍增','发光','等级提升','特别强壮','特别快速','诅咒','魔法抵抗','火焰强化',
  '死亡放毒','都瑞尔死亡效果','血鸦效果','狂怒','特殊伤害','同伴死亡','勇士','闪电强化','冰冷强化','可雇佣',
  '圣甲虫放电','自毁','任务完成','毒素攻击','窃贼','法力燃烧','传送','灵体攻击','石肤','多重射击',
  '光环强化','自爆','火刺爆炸','仆从自爆','死亡后行动','死亡碎裂','幽灵','狂热','附身','狂暴',
  '死亡生虫','持续奔跑','死亡放电','死亡时行动','隐藏尸体',
];
const grants = new Set([5, 6, 27, 30]);
export function groupAffixes(ids: number[]) {
  const own: string[] = [], granted: string[] = [];
  for (const id of ids) if (id) (grants.has(id) ? granted : own).push(affixNames[id]);
  return { own, granted };
}

export interface PetEntry {
  uid: string;
  payload: Uint8Array;
  monsterRow: number;
  affixes: number[];
  seed: number;
  collectedAt: string;
  sourceCharacter: string;
}

// FNV-1a is just an index. Compare all bytes too, and reject collisions.
export function payloadHash(bytes: Uint8Array) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of bytes) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, '0');
}

export function samePet(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function entry(payload: Uint8Array, sourceCharacter: string, collectedAt: string): PetEntry {
  const pet = decodeDemon(payload);
  return { uid: payloadHash(payload), payload: pet.payload, monsterRow: pet.monsterRow,
    affixes: pet.affixes, seed: pet.seed, sourceCharacter, collectedAt };
}

export function collectPet(list: PetEntry[], ch: D2Character) {
  if (ch.classId !== 7 || ch.gameVersion !== 3 || ch.follower?.status !== 'bound')
    throw new Error('只能收藏术士已绑定的恶魔');
  const pet = entry(ch.follower.payload, ch.name, new Date().toISOString());
  const old = list.find(e => e.uid === pet.uid);
  if (!old) return [pet, ...list];
  if (!samePet(old.payload, pet.payload)) throw new Error('收藏编号冲突，已保留原收藏');
  return list;
}

export function serializeGallery(entries: PetEntry[]) {
  return JSON.stringify({ format: 'HLB-Pets-1', pets: entries.map(e => ({ ...e, payload: Array.from(e.payload) })) });
}

export function parseGallery(text: string): PetEntry[] {
  const data = JSON.parse(text);
  const invalid = new Error('陈列室文件损坏或版本不支持，已停止写入');
  if (data?.format !== 'HLB-Pets-1' || !Array.isArray(data.pets)) throw invalid;
  const seen = new Set<string>();
  return data.pets.map((e: PetEntry) => {
    if (!Array.isArray(e?.payload) || e.payload.length !== 116 ||
        !e.payload.every(b => Number.isInteger(b) && b >= 0 && b <= 255) ||
        typeof e.sourceCharacter !== 'string' || typeof e.collectedAt !== 'string' || !Number.isFinite(Date.parse(e.collectedAt))) throw invalid;
    const parsed = entry(Uint8Array.from(e.payload), e.sourceCharacter, e.collectedAt);
    if (parsed.uid !== e.uid || seen.has(e.uid) || parsed.seed !== e.seed || parsed.monsterRow !== e.monsterRow ||
        JSON.stringify(parsed.affixes) !== JSON.stringify(e.affixes)) throw invalid;
    seen.add(e.uid);
    return parsed;
  });
}

export function deploymentBlocker(ch: D2Character, target?: PetEntry): string | undefined {
  if (ch.classId !== 7 || ch.gameVersion !== 3) return '只有术士能部署绑定恶魔，其他职业的宠物会被游戏清除。';
  if (!ch.follower || ch.warnings.length) return '角色存档异常，无法部署。';
  if (ch.follower.status === 'invalid') return ch.follower.reason + '，无法部署。';
  if (!target) return;
  if (target.payload.length !== 116 || payloadHash(target.payload) !== target.uid)
    return '收藏载荷校验失败，无法部署。';
  if (ch.follower.status === 'bound' && samePet(ch.follower.payload, target.payload))
    return '当前已绑定这只恶魔。';
}
