// The two languages of the workshop page. Texts that stand in index.html are Chinese there and
// English in pagetext.ts; everything the page builds itself is here. `Messages` makes the
// compiler refuse an English text that is missing.
import { PAGE_EN } from './pagetext.ts';

export type Language = 'zh-Hant-TW' | 'en';
/** A text that is looked up again when the language changes. */
export type Text = () => string;

const zh = {
  kinds: {
    sidewalk: '人行道',
    car: '車道',
    bike: '自行車道',
    'bus-lane': '公車道',
    refuge: '庇護島',
    buffer: '設施帶',
    'bus-bay': '公車彎',
  },

  // ---- editing ----
  tooNarrow: (kind: string, min: string) => `${kind}最窄 ${min} 公尺。`,
  tooWide: (most: string) => `一塊最寬 ${most} 公尺。`,
  streetFull: '路寬已經用完。先縮窄別的積木，或把路寬改大。',
  tooManyBlocks: (most: number) => `一個斷面最多 ${most} 塊。`,
  noRoom: (left: string, kind: string, min: string) =>
    `剩 ${left} 公尺，放不下${kind}（最窄 ${min} 公尺）。先縮窄別的積木，或把路寬改大。`,
  picture: (section: string) => `${section}的街道斷面`,
  block: (n: number, kind: string, width: string) => `第 ${n} 塊，${kind}，${width} 公尺`,
  unused: '未用',
  today: '現況',
  unnamed: '未命名方案',
  sameName: (name: string, n: number) => `${name}（${n}）`,
  extraPlan: (name: string) => `${name}（超出名額）`,
  addPlan: '＋ 新方案',
  planName: (letter: string) => `方案 ${letter}`,
  newPlan: '新方案',
  copied: (from: string, to: string) => `已把「${from}」複製成「${to}」，在這裡改不會動到原本的斷面。`,
  budget: (total: string, used: string, left: string) => `路寬 ${total} 公尺，已用 ${used}，剩 ${left}`,
  overflow: (n: number) => `有 ${n} 塊放不進路寬（多人同時加寬時會發生），目前沒有畫出來。把路寬改大，或 `,
  deleteOverflow: '刪除放不下的積木',
  chooseBlock: '先選一塊積木',
  totalRange: (least: string, most: string) =>
    `路寬要在 ${least}～${most} 公尺之間（不能小於任何一個斷面已經用掉的寬度）。`,
  planGone: '這個方案被刪除了，已回到現況。',
  planDeleted: (name: string) => `已刪除「${name}」，它的插針也一起收起來，按「撤銷」可以還原。`,

  // ---- indicators ----
  metres: (m: string) => `${m} 公尺`,
  seconds: (n: number) => `${n} 秒`,
  people: (n: string) => `約 ${n} 人`,
  before: (value: string) => `現況 ${value}`,
  noRoad: '沒有車道要過',
  stages: (n: number, longest: string) => `分 ${n} 段，最長一段 ${longest} 公尺`,
  oneStage: (length: string) => `一次走完 ${length} 公尺`,
  capacity: '每小時運人量上限',
  bothWays: '各車道雙向合計',
  walkUsual: '行人過街',
  walkSchool: '學童過街',
  schoolSpeed: '以每秒 0.8 公尺計',
  noWarnings: '沒有觸發安全提醒。',
  addBlocks: '加幾塊積木就會開始估算。',
  must: '應',
  should: '宜',
  notice: '提醒',
  warning: (level: string, text: string, source: string) => [`${level}：`, `${text}（${source}）`] as [string, string],
  code: (section: string) => `設計規範 ${section}`,
  codeSidewalks: '設計規範第六章',
  noSidewalk: (left: boolean, right: boolean) => `${[left && '左側', right && '右側'].filter(Boolean).join('、')}沒有人行道。`,
  refugeRequired: (length: string) => `過街距離 ${length} 公尺，達 25 公尺，應設庇護島。`,
  refugeAdvised: (length: string) => `過街距離 ${length} 公尺，達 15 公尺，宜設庇護島。`,
  narrowRefuges: (n: number) => `${n} 座庇護島不到 1.5 公尺，行人不容易站穩，過街時間不把它當成中途停留點。`,
  narrowWalks: (n: number) => `${n} 段人行道不到 2.5 公尺（淨寬還要再扣掉路燈、電箱等設施）。`,
  narrowLanes: (n: number) => `${n} 條車道不到 3 公尺，只有服務道路可以這麼窄。`,
  narrowBuses: (n: number) => `${n} 條公車道不到 3.5 公尺。`,
  innerBay: '公車彎夾在車道中間，乘客要穿越車道才能上車。',

  // ---- pins ----
  fromLeft: (m: string) => `左起 ${m} 公尺`,
  junction: '路口',
  inBlock: (n: number, kind: string) => `第 ${n} 塊，${kind}`,
  place: (section: string, where: string) => `${section}，${where}`,
  remove: '刪除',
  removePin: (n: number) => `刪除第 ${n} 則留言`,
  pinEmpty: '先寫下說明再插針。',
  pinLine: (place: string, text: string) => `${place}：${text}`,

  // ---- the vote ----
  noVoterStorage: '這個瀏覽器不能存匿名編號，重新整理後會被當成另一個人。',
  voteHelp: '照喜歡的順序點方案，再點一次取消。不用全部排完。',
  extraPlans: (most: number, extra: number) =>
    `方案超過 ${most} 個，後面 ${extra} 個不列入投票，請先刪到 ${most} 個以內。`,
  needPlans: '要有 2 個以上的方案才能投票。用上面的「＋ 新方案」建立。',
  unranked: '還沒排',
  rank: (n: number) => `第 ${n} 志願`,
  cast: '送出投票',
  recast: '改投',
  withdraw: '收回我的票',
  quote: (name: string) => `「${name}」`,
  join: (parts: string[]) => parts.join('、'),
  myVote: (ranking: string[], missing: string, sent: boolean) =>
    `你投的是：${ranking.join(' ＞ ')}。${missing ? `沒排到${missing}。` : ''}${sent ? '' : '上面的修改還沒送出。'}`,
  notVoted: '你還沒投票。',
  noVoteYet: '還沒開始投票。',
  noBallots: '還沒有人投票。',
  winner: (name: string, ballots: number) => `${name}勝出，共 ${ballots} 票。`,
  tie: (names: string, ballots: number) => `平手：${names}，共 ${ballots} 票。計票分不出高下，請現場討論決定。`,
  plan: '方案',
  round: (n: number) => `第 ${n} 輪`,
  votes: (n: number, out: boolean) => `${n} 票${out ? '，淘汰' : ''}`,
  exhausted: '沒有下一個志願',

  // ---- other people ----
  participant: (n: string) => `參與者 #${n}`,
  editing: (name: string) => `${name} 編輯中`,
  peers: (n: number) => `連線中的其他分頁：${n}`,
  offline: '已斷線，修改照常存在本機',
  disconnect: '斷線',
  reconnect: '重新連線',
  rejected: (n: number) => `收到 ${n} 個解不開的封包（金鑰不符或資料被改過），已丟棄。`,
  news: (parts: string[]) => `其他人：${parts.join('；')}。`,
  newsSections: (names: string) => `修改了${names}的斷面`,
  newsPlansAdded: (names: string) => `新增方案${names}`,
  newsPlansGone: (names: string) => `刪除方案${names}`,
  newsRenamed: (names: string) => `方案改名為${names}`,
  newsPinsAdded: (n: number) => `新增 ${n} 則留言`,
  newsPinsGone: (n: number) => `刪除 ${n} 則留言`,
  newsVotes: '投票有更新',
  newsStreet: '改了街道名稱或路寬',

  // ---- files and the room ----
  fileTooBig: (kb: number) => `沒有匯入：檔案超過 ${kb} KB。`,
  notImported: (why: string) => `沒有匯入，房間沒有改變：${why}。`,
  sectionTooWide: (sum: string, total: string) =>
    `檔案的積木共 ${sum} 公尺，這裡的路寬只有 ${total} 公尺。先把路寬改大`,
  replaced: (name: string) => `已用檔案取代「${name}」的積木，按「撤銷」可以還原。`,
  fileUnreadable: '檔案讀不進來。',
  linkCopied: '已複製。拿到連結的人都能讀、改、刪全部內容。',
  linkNotCopied: '複製失敗，請直接複製網址列。',
  badLink: '房間連結格式不對。請向分享的人要完整的連結。',
  startFailed: '頁面啟動失敗。',
  section: {
    notJson: '不是 JSON 檔',
    notOurs: '不是本工具的斷面檔',
    version: '斷面檔的版本不支援',
    name: '名稱不是 100 字以內的文字',
    total: (min: number, max: number) => `路寬 totalCm 要是 ${min}～${max} 的整數公分`,
    count: (max: number) => `segments 要有 1～${max} 塊`,
    kind: (n: number) => `第 ${n} 塊的種類不認得`,
    width: (n: number, kind: string, min: number, max: number) =>
      `第 ${n} 塊（${kind}）的寬度要是 ${min}～${max} 的整數公分`,
    sum: (sum: string, total: string) => `各塊加起來 ${sum} 公尺，超過路寬 ${total} 公尺`,
  },

  // ---- saving and syncing (session.ts) ----
  reasons: {
    TooLong: '文字太長',
    Full: '文件已滿',
    Frozen: '這一項已到版本上限，改不動',
    TooLarge: '超過大小上限',
    WrongRoom: '是另一個房間的資料',
    WrongLibrary: '不是這個版本的檔案',
    Corrupt: '內容損壞或版本不符',
    Truncated: '檔案不完整',
    BadHeader: '不是匯出檔',
    BadChecksum: '檔案損壞',
  } as Record<string, string>,
  unknownReason: '未知的錯誤',
  noStorage: '這個瀏覽器不能寫入本機存檔，關掉分頁後修改會消失。請先匯出檔案。',
  storageFull: '瀏覽器儲存空間不足，最近的修改還沒寫進本機存檔。請匯出檔案，清出空間後再改一次。',
  storageUnreadable: '本機存檔解不開或併不進來，沒有覆寫它。最近的修改只在這個分頁，請匯出檔案。',
  saveFailed: '寫入本機存檔失敗，最近的修改只在這個分頁。請匯出檔案。',
  historyFailed: '歷史快照寫不進去（不影響目前的存檔）',
  notMerged: (from: 'peer' | 'store', why: string) =>
    `${from === 'peer' ? '對方' : '另一個分頁的存檔'}的變更併不進來：${why}`,
  answerFailed: (why: string) => `回覆對方失敗：${why}`,
  badDocument: (why: string) => `收到的文件打不開：${why}`,
  writeFailed: (why: string) => `寫入失敗：${why}`,
  nothingToUndo: '沒有可以撤銷的動作',
  nothingToRedo: '沒有可以重做的動作',
  noVisibleChange: '畫面沒有變化：這一項後來被別人改過，保留現在的內容',
  fieldsKept: (n: number) => `${n} 個欄位後來被改過，保留現在的值`,
  exportFailed: (why: string) => `匯出失敗：${why}`,
  importFailed: (why: string) => `匯入失敗：${why}`,
  wrongKey: '解不開（不是這個房間的金鑰，或檔案損壞）',
  imported: '已併入匯出檔',
  storedCopyBroken: '這個房間在本機的存檔打不開：連結裡的金鑰不對，或存檔已損壞。存檔沒有被改動。',

  // ---- printing ----
  onlyToday: '還沒有方案，只印現況',
  pinsFit: (n: number) => `${n} 則留言都印得下。`,
  pinsCut: (all: number, without: number, withQr: number) =>
    `留言共 ${all} 則。不印 QR Code 印得下前 ${without} 則，印 QR Code 印得下前 ${withQr} 則，紙上會註明還有幾則。要完整清單請用「下載全部留言」。`,
  paper: {
    untitled: '街道改造',
    running: (title: string) => `${title}　街道改造提案書`,
    page: (date: string, n: number) => `${date}　第 ${n} 頁，共 2 頁`,
    heading: (title: string) => `${title}　改造提案`,
    width: (m: string) => `路寬 ${m} 公尺。`,
    compares: (plan: string) => `比較現況與「${plan}」。`,
    noPlan: '還沒有改造方案，只列出現況。',
    before: '改造前（現況）',
    after: (plan: string) => `改造後：${plan}`,
    colon: (a: string, b: string) => `${a}：${b}`,
    kindTotal: (kind: string, n: number, m: string) => `${kind} ${n} 塊共 ${m} 公尺`,
    noBlocks: '還沒有積木',
    stop: '。',
    hidden: (n: number) => `另有 ${n} 塊放不進路寬，沒有畫出來。`,
    indicator: '指標（估算）',
    columns: ['改造前', '改造後', '變化'],
    capacity: '每小時運人量上限（各車道雙向合計）',
    distance: '過街距離（路緣到路緣）',
    walkUsual: '過街秒數，一般行人（最長一段）',
    walkSchool: '過街秒數，學童多的地點（最長一段）',
    warnings: '安全提醒',
    items: (n: number) => `${n} 項`,
    same: '不變',
    share: (percent: string) => `（${percent}）`,
    warningsBefore: '改造前的提醒',
    warningsAfter: '改造後的提醒',
    warningsOnly: '提醒',
    warning: (level: string, text: string, source: string) => `［${level}］${text}（${source}）`,
    noWarnings: '沒有觸發提醒。',
    method:
      '指標是用斷面寬度推估，不是交通量調查，也不能代替設計審查。運人量係數：Global Street Design Guide。' +
      '步行速率：道路交通標誌標線號誌設置規則第 231 條。提醒門檻：市區道路及附屬工程設計規範（115 年 4 月 23 日修正）。',
    result: '排序投票結果',
    rules:
      '每輪淘汰票數最少的方案，選票轉給下一個志願，過半者勝。一個瀏覽器一票；換瀏覽器或清除資料就能再投，這份結果適合現場凝聚共識，不能當成正式表決。',
    qr: '房間連結的 QR Code',
    back: '回到這個房間',
    qrWarning: '這個 QR Code 就是房間的鑰匙：拿到這張紙的人都能讀、改、刪房間的全部內容。',
    qrLimit: '目前只有同一個瀏覽器的分頁會自動同步。用別的裝置掃描後，要再匯入房間檔才看得到內容。',
    pins: (n: number) => `插針留言（${n} 則）`,
    pinsLeft: (n: number) => `版面放不下，另有 ${n} 則沒有印出來。完整清單請在頁面按「下載全部留言」。`,
    noPins: '沒有留言。',
  },
};
export type Messages = typeof zh;

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const are = (n: number, one: string) => `${count(n, one)} ${n === 1 ? 'is' : 'are'}`;

const en: Messages = {
  kinds: {
    sidewalk: 'Sidewalk',
    car: 'Car lane',
    bike: 'Bike lane',
    'bus-lane': 'Bus lane',
    refuge: 'Refuge',
    buffer: 'Buffer',
    'bus-bay': 'Bus bay',
  },

  tooNarrow: (kind, min) => `${kind}: at least ${min} m wide.`,
  tooWide: (most) => `A block is at most ${most} m wide.`,
  streetFull: 'The street width is used up. Narrow another block, or widen the street.',
  tooManyBlocks: (most) => `A section holds at most ${most} blocks.`,
  noRoom: (left, kind, min) =>
    `${kind} does not fit: ${left} m left, at least ${min} m needed. Narrow another block, or widen the street.`,
  picture: (section) => `Street section: ${section}`,
  block: (n, kind, width) => `Block ${n}, ${kind}, ${width} m`,
  unused: 'free',
  today: 'Existing street',
  unnamed: 'Unnamed plan',
  sameName: (name, n) => `${name} (${n})`,
  extraPlan: (name) => `${name} (over the limit)`,
  addPlan: '+ New plan',
  planName: (letter) => `Plan ${letter}`,
  newPlan: 'New plan',
  copied: (from, to) => `Copied “${from}” to “${to}”. Changes here leave the original alone.`,
  budget: (total, used, left) => `Width ${total} m, used ${used} m, left ${left} m`,
  overflow: (n) =>
    `${count(n, 'block')} ${n === 1 ? 'does' : 'do'} not fit (this happens when several people widen blocks at once) and ${n === 1 ? 'is' : 'are'} not drawn. Widen the street, or `,
  deleteOverflow: 'Delete what does not fit',
  chooseBlock: 'Choose a block',
  totalRange: (least, most) =>
    `The street width must be between ${least} and ${most} m, and not less than any section already uses.`,
  planGone: 'This plan was deleted. Back to the existing street.',
  planDeleted: (name) => `Deleted “${name}” and put its pins away. “Undo” brings them back.`,

  metres: (m) => `${m} m`,
  seconds: (n) => `${n} s`,
  people: (n) => `about ${n}`,
  before: (value) => `existing: ${value}`,
  noRoad: 'no roadway to cross',
  stages: (n, longest) => `${n} stages, the longest ${longest} m`,
  oneStage: (length) => `${length} m in one go`,
  capacity: 'People per hour, at most',
  bothWays: 'all lanes, both directions',
  walkUsual: 'Time to cross',
  walkSchool: 'Time to cross, children',
  schoolSpeed: 'at 0.8 m per second',
  noWarnings: 'No safety reminders.',
  addBlocks: 'Add some blocks to see estimates.',
  must: 'Required',
  should: 'Advised',
  notice: 'Note',
  warning: (level, text, source) => [`${level}: `, `${text} (${source})`],
  code: (section) => `Design Standards ${section}`,
  codeSidewalks: 'Design Standards, ch. 6',
  noSidewalk: (left, right) => `No sidewalk on the ${left && right ? 'left and right' : left ? 'left' : 'right'}.`,
  refugeRequired: (length) => `The crossing is ${length} m. From 25 m a refuge island is required.`,
  refugeAdvised: (length) => `The crossing is ${length} m. From 15 m a refuge island is advised.`,
  narrowRefuges: (n) =>
    `${are(n, 'refuge island')} narrower than 1.5 m: hard to wait on, and not counted as a stop on the way across.`,
  narrowWalks: (n) => `${are(n, 'sidewalk')} narrower than 2.5 m (lamp posts and utility boxes take more off).`,
  narrowLanes: (n) => `${are(n, 'car lane')} narrower than 3 m, which only service roads may be.`,
  narrowBuses: (n) => `${are(n, 'bus lane')} narrower than 3.5 m.`,
  innerBay: 'A bus bay lies between traffic lanes: passengers would cross traffic to board.',

  fromLeft: (m) => `${m} m from the left`,
  junction: 'Junction',
  inBlock: (n, kind) => `Block ${n}, ${kind}`,
  place: (section, where) => `${section}, ${where}`,
  remove: 'Delete',
  removePin: (n) => `Delete comment ${n}`,
  pinEmpty: 'Write a comment before placing the pin.',
  pinLine: (place, text) => `${place}: ${text}`,

  noVoterStorage: 'This browser cannot keep your anonymous id. After a reload you count as somebody else.',
  voteHelp: 'Choose plans in the order you like them, and again to take one back. You need not rank them all.',
  extraPlans: (most, extra) =>
    ` There are more than ${most} plans. The last ${extra} ${extra === 1 ? 'is' : 'are'} left out of the vote; delete some first.`,
  needPlans: 'A vote needs at least 2 plans. Make them with “+ New plan” above.',
  unranked: 'Not ranked',
  rank: (n) => `Choice ${n}`,
  cast: 'Cast vote',
  recast: 'Change vote',
  withdraw: 'Withdraw my vote',
  quote: (name) => `“${name}”`,
  join: (parts) => parts.join(', '),
  myVote: (ranking, missing, sent) =>
    `Your vote: ${ranking.join(' > ')}.${missing ? ` Not ranked: ${missing}.` : ''}${sent ? '' : ' The change above is not sent yet.'}`,
  notVoted: 'You have not voted yet.',
  noVoteYet: 'Voting has not started.',
  noBallots: 'No votes yet.',
  winner: (name, ballots) => `${name} wins. ${count(ballots, 'ballot')} in all.`,
  tie: (names, ballots) =>
    `Tie: ${names}. ${count(ballots, 'ballot')} in all. The count does not separate them; please decide together.`,
  plan: 'Plan',
  round: (n) => `Round ${n}`,
  votes: (n, out) => `${n}${out ? ', out' : ''}`,
  exhausted: 'No further choice',

  participant: (n) => `Participant #${n}`,
  editing: (name) => `${name} is editing`,
  peers: (n) => `Other tabs connected: ${n}`,
  offline: 'Disconnected. Changes are still saved here',
  disconnect: 'Disconnect',
  reconnect: 'Reconnect',
  rejected: (n) => `Dropped ${count(n, 'packet')} that did not open (wrong key, or altered data).`,
  news: (parts) => `Others: ${parts.join('; ')}.`,
  newsSections: (names) => `changed the section of ${names}`,
  newsPlansAdded: (names) => `added ${names}`,
  newsPlansGone: (names) => `deleted ${names}`,
  newsRenamed: (names) => `renamed a plan to ${names}`,
  newsPinsAdded: (n) => `added ${count(n, 'comment')}`,
  newsPinsGone: (n) => `deleted ${count(n, 'comment')}`,
  newsVotes: 'the vote changed',
  newsStreet: 'changed the street name or width',

  fileTooBig: (kb) => `Not imported: the file is larger than ${kb} KB.`,
  notImported: (why) => `Not imported, the room is unchanged: ${why}.`,
  sectionTooWide: (sum, total) =>
    `the blocks in the file take ${sum} m and this street is ${total} m wide. Widen the street first`,
  replaced: (name) => `Replaced the blocks of “${name}” with the file. “Undo” brings them back.`,
  fileUnreadable: 'The file could not be read.',
  linkCopied: 'Copied. Anyone with the link can read, change and delete everything.',
  linkNotCopied: 'Copying failed. Please copy the address bar.',
  badLink: 'This is not a valid room link. Ask the person who shared it for the whole link.',
  startFailed: 'The page could not start.',
  section: {
    notJson: 'it is not a JSON file',
    notOurs: 'it is not a section file of this tool',
    version: 'this version of section files is not supported',
    name: 'the name is not a text of at most 100 characters',
    total: (min, max) => `totalCm must be a whole number from ${min} to ${max}`,
    count: (max) => `segments must hold 1 to ${max} blocks`,
    kind: (n) => `the kind of block ${n} is unknown`,
    width: (n, kind, min, max) => `the width of block ${n} (${kind}) must be a whole number of cm from ${min} to ${max}`,
    sum: (sum, total) => `the blocks add up to ${sum} m, more than the street width of ${total} m`,
  },

  reasons: {
    TooLong: 'the text is too long',
    Full: 'the document is full',
    Frozen: 'this item has reached its version limit and can no longer change',
    TooLarge: 'it is over the size limit',
    WrongRoom: 'it belongs to another room',
    WrongLibrary: 'the file is from another version',
    Corrupt: 'the content is damaged or from another version',
    Truncated: 'the file is incomplete',
    BadHeader: 'it is not an exported file',
    BadChecksum: 'the file is damaged',
  },
  unknownReason: 'unknown error',
  noStorage: 'This browser cannot save here. Changes are lost when the tab closes. Please export a file first.',
  storageFull: 'The browser is out of storage, and the latest changes are not saved. Export a file, free some space and edit again.',
  storageUnreadable:
    'The saved copy does not open or merge and was not overwritten. The latest changes are only in this tab. Please export a file.',
  saveFailed: 'Saving failed. The latest changes are only in this tab. Please export a file.',
  historyFailed: 'The history snapshot was not saved (the document itself is).',
  notMerged: (from, why) => `Changes from ${from === 'peer' ? 'another tab' : 'the copy saved by another tab'} could not be merged: ${why}`,
  answerFailed: (why) => `Could not answer another tab: ${why}`,
  badDocument: (why) => `The document received does not open: ${why}`,
  writeFailed: (why) => `The change was refused: ${why}`,
  nothingToUndo: 'Nothing to undo',
  nothingToRedo: 'Nothing to redo',
  noVisibleChange: 'Nothing changed on screen: somebody else has edited this since, and their version stays',
  fieldsKept: (n) => `${count(n, 'field')} changed since then and ${n === 1 ? 'stays as it is' : 'stay as they are'}`,
  exportFailed: (why) => `Export failed: ${why}`,
  importFailed: (why) => `Import failed: ${why}`,
  wrongKey: 'it does not open (the key of another room, or a damaged file)',
  imported: 'Merged the exported file',
  storedCopyBroken:
    'The copy of this room saved here does not open: the key in the link is wrong, or the copy is damaged. It was left as it is.',

  onlyToday: 'No plans yet: print the existing street only',
  pinsFit: (n) => (n === 1 ? 'The comment fits on the paper.' : `All ${n} comments fit on the paper.`),
  pinsCut: (all, without, withQr) =>
    `There are ${all} comments. Without the QR code the first ${without} fit, with it the first ${withQr}; the paper says how many are missing. For the full list use “Download all comments”.`,
  paper: {
    untitled: 'Street redesign',
    running: (title) => `${title} · Street redesign proposal`,
    page: (date, n) => `${date} · Page ${n} of 2`,
    heading: (title) => `${title}: redesign proposal`,
    width: (m) => `Street width ${m} m. `,
    compares: (plan) => `Compares the existing street with “${plan}”.`,
    noPlan: 'There is no plan yet, so only the existing street is shown.',
    before: 'Before (existing street)',
    after: (plan) => `After: ${plan}`,
    colon: (a, b) => `${a}: ${b}`,
    kindTotal: (kind, n, m) => `${n} × ${kind} (${m} m)`,
    noBlocks: 'No blocks yet',
    stop: '. ',
    hidden: (n) => `${are(n, 'more block')} too wide for the street and not drawn.`,
    indicator: 'Indicator (estimate)',
    columns: ['Before', 'After', 'Change'],
    capacity: 'People per hour, at most (all lanes, both directions)',
    distance: 'Crossing distance (kerb to kerb)',
    walkUsual: 'Time to cross, most people (longest stage)',
    walkSchool: 'Time to cross, where many children walk (longest stage)',
    warnings: 'Safety reminders',
    items: (n) => String(n),
    same: 'same',
    share: (percent) => ` (${percent})`,
    warningsBefore: 'Reminders before',
    warningsAfter: 'Reminders after',
    warningsOnly: 'Reminders',
    warning: (level, text, source) => `[${level}] ${text} (${source})`,
    noWarnings: 'No reminders.',
    method:
      'Estimated from the widths of the section. This is not a traffic survey and does not replace a design review. ' +
      'People per hour: Global Street Design Guide. Walking speed: Taiwan’s Regulations for Road Traffic Signs, Markings and Signals, art. 231. ' +
      'Reminders: Taiwan’s design standards for urban roads, as amended on 23 April 2026.',
    result: 'Result of the ranked vote',
    rules:
      'Each round drops the plan with the fewest votes and passes its ballots to their next choice, until one has more than half. One vote per browser: another browser or cleared data can vote again, so this helps a group agree but is not a formal ballot.',
    qr: 'QR code of the room link',
    back: 'Back to this room',
    qrWarning: 'This QR code is the key to the room: anyone holding this paper can read, change and delete everything in it.',
    qrLimit: 'Only tabs of one browser sync by themselves. After scanning with another device, import a room file to see the content.',
    pins: (n) => `Comments (${n})`,
    pinsLeft: (n) => `${n} more ${n === 1 ? 'does' : 'do'} not fit here. For the full list use “Download all comments” on the page.`,
    noPins: 'No comments.',
  },
};

let current: Language = 'zh-Hant-TW';
export const language = (): Language => current;
/** The texts of the language in use. Call it when a text is needed, do not keep the result. */
export const t = (): Messages => (current === 'en' ? en : zh);
export const number = (n: number): string => n.toLocaleString(current === 'en' ? 'en' : 'zh-TW');
export const longDate = (date: Date): string =>
  date.toLocaleDateString(current === 'en' ? 'en' : 'zh-TW', { year: 'numeric', month: 'long', day: 'numeric' });
export function useLanguage(next: Language): void {
  current = next;
}

const STORAGE = 'street-workshop-language';
/** The choice made earlier in this browser; Chinese if there is none. */
export function savedLanguage(): Language {
  try {
    return localStorage.getItem(STORAGE) === 'en' ? 'en' : 'zh-Hant-TW';
  } catch {
    return 'zh-Hant-TW';
  }
}
export function saveLanguage(): void {
  try {
    localStorage.setItem(STORAGE, current);
  } catch {
    // The choice then lasts until the page is closed.
  }
}

/** The Chinese texts of index.html, kept when they are replaced for the first time. */
const chinese = new Map<string, string>();
/** Translates what stands in index.html: text, `aria-label` and `placeholder`. */
export function translatePage(): void {
  document.documentElement.lang = current;
  for (const [mark, attribute] of [['data-t', null], ['data-t-label', 'aria-label'], ['data-t-hint', 'placeholder']] as const) {
    for (const el of document.querySelectorAll(`[${mark}]`)) {
      const key = el.getAttribute(mark)!;
      if (!chinese.has(key)) chinese.set(key, (attribute ? el.getAttribute(attribute) : el.textContent) ?? '');
      const text = current === 'en' ? PAGE_EN[key]! : chinese.get(key)!;
      if (attribute) el.setAttribute(attribute, text);
      else el.textContent = text;
    }
  }
}
