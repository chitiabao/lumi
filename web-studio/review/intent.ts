const samples = {
  compare: ['比较三组结果', '为什么只换一个反而更差', '只换一处会怎样', '全部替换后呢', '全换和原样有什么区别', '哪个方案更好', '失败数量增加了多少', '为什么多出252条', '有多少排列达标', '为什么局部改进会变坏', '对比达标率', '换耦合器', '固定控制表'],
  regression: ['找出一条新增失败的路径', '定位从合格变成不合格的记录', '给个反例', '哪一路变差了', '找一个退化样本', '查一条新增未达标记录'],
  loss: ['最差插损', '哪条光路损耗最大', '插入损耗最严重的路径', '最大衰减位置', '找最坏的插损', 'worst loss'],
  leakage: ['找出最差串扰', '串扰最大在哪里', '哪一路漏光最严重', '定位串扰最坏点', '最强泄漏', 'worst crosstalk'],
  route: ['解释当前光路', '这条路径达标吗', '输入到输出的功率是多少', '切换目标排列', '解释控制字', '分析当前矩阵', '这一路的串扰和插损', '波长扫描', '当前结果', '看一下现在的情况'],
  interference: ['两路都打开为什么反而变暗', '两束光相遇会怎样', '光去哪了', '为什么会抵消', '解释相消干涉', '相位差180度', '反相叠加', '为什么两路比一路弱', '同时输入', '双开', '打开两束光', '相干的原理', '为何输出接近零', '能量守恒吗'],
  truth: ['对比四种工况', '列出真值表', '什么是异或门', '解释XOR', '如何判断逻辑输出', '门限是多少', '哪些情况亮', '只有一束光时', '左右两路谁更亮', '输入组合', '输出功率是多少', '当前结果', '现在亮吗', '判决阈值'],
  threshold: ['学习一个判决门限', '训练分类器', '自动选择阈值', '帮我找出最合适的分界线', '如何区分高低电平', '预测异或输出', '拟合最佳门限'],
  evolution: ['优化前后对比', '初末轮有什么区别', '迭代过程', '看损失曲线', '优化有没有改善', '哪轮最好', '回到第一轮', '优化目标达成了吗'],
};

type Intent = keyof typeof samples;
type Vector = Map<string, number>;

// 中文字符与相邻字对做 TF-IDF 特征，按最近邻识别同一实验内的提问意图。
function features(text: string) {
  const chars = text.toLowerCase().replace(/[^\p{L}\d]/gu, '');
  const keys = new Set<string>();
  for (let i = 0; i < chars.length; i++) {
    keys.add(chars[i]);
    if (i) keys.add(chars.slice(i - 1, i + 1));
  }
  return keys;
}
const corpus = (Object.keys(samples) as Intent[]).flatMap(intent =>
  samples[intent].map(example => ({intent, keys: features(example)})));
const frequency = new Map<string, number>();
for (const {keys} of corpus) for (const key of keys) frequency.set(key, (frequency.get(key) ?? 0) + 1);
function vector(keys: Set<string>) {
  const weights: Vector = new Map();
  let norm = 0;
  for (const key of keys) {
    const weight = (key.length === 1 ? 0.6 : 1) * Math.log(1 + corpus.length / (frequency.get(key) ?? 1));
    weights.set(key, weight);
    norm += weight ** 2;
  }
  for (const [key, weight] of weights) weights.set(key, weight / Math.sqrt(norm));
  return weights;
}
const training = corpus.map(({intent, keys}) => ({intent, weights: vector(keys)}));
export function classify(question: string, allowed: Intent[]) {
  const input = vector(features(question));
  let best = 0.19;
  let prediction: Intent | undefined;
  for (const {intent, weights} of training) {
    if (!allowed.includes(intent)) continue;
    let score = 0;
    let matches = 0;
    for (const [key, weight] of weights) {
      if (!input.has(key)) continue;
      matches++;
      score += input.get(key)! * weight;
    }
    if (matches >= 2 && score > best) {
      best = score;
      prediction = intent;
    }
  }
  return prediction;
}
