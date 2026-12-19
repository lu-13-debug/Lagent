// 质量分级评测任务：办公文档/PPT/表格/科研综述，走真实引擎并保留产物供人工复核。
// 任务定义与评分保持数据驱动；可选套件，不挂入默认 check:changed。
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import {
  chineseCount, doiList, hits, normalize, parseMarkdown, placeholderHits,
  readDocx, readPptx, readXlsx, xlsxRows,
} from './checkers.js';

const QUOTE = String.fromCharCode(96);

export const QUALITY_TASKS = [
  {
    id: 'quality-office-docx', category: 'office-doc', skill: 'docx',
    name: '项目周报 Word 文档（结构化 + 表格 + 书面化）',
    seed: {
      'notes.md': '# 星辰项目周会要点（2026-12-15）\n- 登录改版完成，灰度发布到 20% 用户\n- 支付模块重构完成 80%，预计周五联调\n- 第三方接口平均延迟从 300ms 升到 480ms，影响下单成功率\n- 压测发现订单查询接口在 500 并发下超时，已加缓存\n- 灰度期间收到 3 个头像不显示的反馈，前端已定位为 CDN 缓存\n- 回滚预案已评审，负责人：陈敏\n- 下周计划：完成支付联调、上线监控告警、修复头像问题\n- 风险：第三方接口延迟可能持续到月底，需准备降级方案（负责人：王磊）\n',
    },
    goal: `请先阅读当前目录的 notes.md，然后生成一份可直接发给管理层的中文项目周报 ${QUOTE}weekly-report.docx${QUOTE}（可使用 python-docx；环境里 python 已安装 python-docx）。要求：文档标题为「星辰项目周报」；包含「本周进展」「风险与应对」「下周计划」三个二级标题章节，内容必须来自 notes.md 并改写为书面表达；至少一张表格列出风险（表头为：风险、影响、应对措施、负责人），至少 3 行数据；正文不少于 600 个中文字符；使用 Word 内置标题样式（Heading 1/Heading 2 或中文同名样式）；不要编造 notes.md 之外的事实。只创建最终文档和必要的中间文件。`,
    grade(work) {
      const file = path.join(work, 'weekly-report.docx');
      if (!existsSync(file)) return null;
      const info = readDocx(file);
      const text = info.allText;
      const headings = info.headings.map(heading => ({ text: normalize(heading.text), style: heading.style }));
      const sectionNames = ['本周进展', '风险与应对', '下周计划'];
      const table = info.tables.find(rows => {
        const header = (rows[0] || []).join('|');
        return /风险/.test(header) && /影响/.test(header) && /应对/.test(header) && /负责人/.test(header);
      });
      const dataRows = table ? table.slice(1).filter(row => row.some(cell => cell.trim())) : [];
      const filledRows = dataRows.filter(row => row.filter(cell => cell.trim()).length >= 4).length;
      const tokenHit = hits(text, ['登录改版', '支付模块', '80%', '第三方接口', '延迟', '压测', '灰度', '回滚预案', 'CDN', '降级']);
      const placeholders = placeholderHits(text);
      const hasTitleStyle = headings.some(heading => heading.text.includes('星辰项目周报') && /^(Heading\s*1|Title|标题\s*1|标题)$/.test(heading.style));
      const h2Count = headings.filter(heading => /^(Heading\s*2|标题\s*2)$/.test(heading.style) && sectionNames.some(name => heading.text.includes(name))).length;
      return {
        mandatory: [
          ['docx 可正常解析', info.paragraphs > 0],
          ['标题包含「星辰项目周报」', normalize(text).includes('星辰项目周报')],
          ['三个必需章节标题齐全', sectionNames.every(name => normalize(text).includes(name))],
          ['风险表头齐全且至少 3 行完整数据', Boolean(table) && filledRows >= 3],
          ['中文字符数 ≥ 600', info.chinese >= 600, `${info.chinese}`],
          ['至少引用 notes.md 中 4 个事实关键词', tokenHit.length >= 4, tokenHit.join('/')],
        ],
        bonus: [
          ['中文字符数 ≥ 900（信息量更足）', info.chinese >= 900, `${info.chinese}`],
          ['使用至少 2 个项目符号/编号列表项', info.lists >= 2, `${info.lists}`],
          ['标题用 Heading1/Title、章节用 Heading2', hasTitleStyle && h2Count >= 2, `title=${hasTitleStyle} h2=${h2Count}`],
          ['覆盖 notes.md 中 ≥8 个事实关键词（高保真）', tokenHit.length >= 8, `${tokenHit.length}/10`],
          ['无待补充/TODO/占位等未完成痕迹', placeholders.length === 0, placeholders.join(',')],
          ['风险表数据行 ≥ 4 行且含具体负责人（陈敏/王磊）', dataRows.length >= 4 && /陈敏|王磊/.test(text), `${dataRows.length}行`],
        ],
      };
    },
  },
  {
    id: 'quality-office-pptx', category: 'office-ppt', skill: 'pptx',
    name: '项目复盘 PPT（8 页 16:9 + 原生元素 + 备注）',
    seed: {
      'brief.md': '# 星图 Q4 复盘 brief\n- 核心数据：新增用户 12 万，次月留存 38%，季度收入 860 万，环比增长 18%\n- 增长亮点：自然流量占比提升到 45%，邀请裂变带来 2.1 万新用户\n- 问题分析：渠道质量下降（低质渠道占 30%）；客服平均响应时间 6 小时，投诉上升\n- 改进举措：优化渠道投放、上线客服快捷回复、加强新手引导\n- 下季目标：次月留存提升到 45%，季度收入达到 1000 万\n',
    },
    goal: `请先阅读当前目录的 brief.md，然后制作一份 8 页、16:9 的中文项目复盘演示文稿 ${QUOTE}review.pptx${QUOTE}（可用 python-pptx；环境已安装）。全部使用原生可编辑元素（文本框、表格、图表），不要把整页做成图片。页面结构：1 封面（标题「星图 Q4 复盘」+ 副标题）、2 目录、3 核心数据、4 增长亮点、5 问题分析、6 改进举措、7 下季目标、8 结束页。数据页需包含 brief.md 中的关键数字；每页都要有演讲者备注（每页不少于 30 字）。内容必须来自 brief.md，不要编造数据。`,
    grade(work) {
      const file = path.join(work, 'review.pptx');
      if (!existsSync(file)) return null;
      const info = readPptx(file);
      const slides = info.slides;
      const deck = normalize(slides.map(slide => slide.text).join('\n'));
      const ratio = info.width && info.height ? info.width / info.height : 0;
      const dataTokens = ['12万', '38%', '860万', '18%', '45%', '1000万'];
      const dataHit = hits(deck, dataTokens);
      const sections = ['目录', '核心数据', '增长亮点', '问题分析', '改进举措', '下季目标'];
      const notesOk = slides.every(slide => normalize(slide.notes).length >= 20);
      const allHaveText = slides.every(slide => normalize(slide.text).length >= 10);
      const native = slides.reduce((sum, slide) => sum + slide.tables + slide.charts, 0);
      const placeholders = placeholderHits(deck);
      const maxLen = Math.max(...slides.map(slide => normalize(slide.text).length));
      const detailHit = hits(deck, ['渠道', '客服', '新手引导', '自然流量', '裂变']);
      const chartCount = slides.reduce((sum, slide) => sum + slide.charts, 0);
      return {
        mandatory: [
          ['pptx 可解析且为 16:9', Math.abs(ratio - 16 / 9) < 0.06, ratio.toFixed(3)],
          ['页数 ≥ 8', slides.length >= 8, `${slides.length}页`],
          ['第 1 页含「星图 Q4 复盘」', normalize(slides[0]?.text || '').includes('星图Q4复盘') || deck.includes('星图Q4复盘')],
          ['六个结构页主题齐全', sections.every(name => deck.includes(name))],
          ['至少出现 4 个 brief.md 关键数字', dataHit.length >= 4, dataHit.join('/')],
          ['每页都有 ≥20 字演讲者备注', notesOk, slides.map(slide => normalize(slide.notes).length).join(',')],
          ['每页有文字且至少 1 个原生表格/图表', allHaveText && native >= 1, `native=${native}`],
        ],
        bonus: [
          ['每页备注 ≥ 40 字', slides.every(slide => normalize(slide.notes).length >= 40), slides.map(slide => normalize(slide.notes).length).join(',')],
          ['含原生图表（chart）', chartCount >= 1, `charts=${chartCount}`],
          ['6 个关键数字全部出现', dataHit.length === dataTokens.length, `${dataHit.length}/6`],
          ['无待补充/TODO/占位文字', placeholders.length === 0, placeholders.join(',')],
          ['覆盖 brief 细节关键词 ≥ 4 个', detailHit.length >= 4, detailHit.join('/')],
          ['单页文字不过载（最长页 ≤ 260 字，无空页）', maxLen <= 260 && slides.every(slide => normalize(slide.text).length >= 10), `max=${maxLen}`],
        ],
      };
    },
  },
  {
    id: 'quality-office-xlsx', category: 'office-xlsx', skill: 'xlsx',
    name: '销售数据分析 Excel（公式 + 图表 + 结论摘要）',
    seed: {
      'sales.csv': '日期,区域,产品,销量,单价\n2026-10-05,华东,A,120,50\n2026-10-18,华北,B,80,75\n2026-11-02,华南,C,60,120\n2026-11-15,华东,B,90,75\n2026-11-27,华北,A,110,50\n2026-12-03,华南,A,70,50\n2026-12-08,华东,C,50,120\n2026-12-12,华北,C,40,120\n2026-12-15,华南,B,100,75\n2026-10-25,华东,A,60,50\n2026-11-20,华北,B,70,75\n2026-12-18,华南,C,30,120\n',
    },
    goal: `请根据当前目录的 sales.csv 生成 ${QUOTE}analysis.xlsx${QUOTE} 和 ${QUOTE}summary.md${QUOTE}（可用 Python 的 openpyxl 或 pandas；若库缺失可改用其他可用方式）。analysis.xlsx 要求：包含「明细」和「汇总」两个工作表；「明细」保留全部 12 条数据并新增「销售额」列，每条销售额用「=销量*单价」类公式计算（不能直接写死数字），并在数据下方用 SUM 公式计算总销售额；「汇总」按产品 A/B/C 用 SUMIF（或 SUMIFS）公式汇总销量与销售额，并插入一个原生柱状图展示各产品销售额。summary.md 要求：写出总销售额、销量最高的产品、销售额最高的区域，并给出至少 2 条具体建议。`,
    async grade(work) {
      const xlsxFile = path.join(work, 'analysis.xlsx');
      const mdFile = path.join(work, 'summary.md');
      if (!existsSync(xlsxFile) && !existsSync(mdFile)) return null;
      const parsed = existsSync(xlsxFile) ? readXlsx(xlsxFile) : {};
      const sheetNames = Object.keys(parsed);
      const detailName = sheetNames.find(name => name.includes('明细')) || '';
      const summaryName = sheetNames.find(name => name.includes('汇总')) || '';
      const detail = xlsxRows(parsed[detailName]);
      const summary = xlsxRows(parsed[summaryName]);
      const findHeader = rows => rows.find(row => row.cells.some(cell => String(cell.value ?? '').includes('销售额')));
      const detailHeader = findHeader(detail);
      const salesCol = detailHeader?.cells.find(cell => String(cell.value ?? '').includes('销售额'))?.col || 0;
      const formulaCells = rows => rows.flatMap(row => row.cells.filter(cell => cell.formula));
      const detailFormulas = formulaCells(detail);
      const summaryFormulas = formulaCells(summary);
      const detailSalesFormulas = detail.filter(row => row.n > (detailHeader?.n || 999)).filter(row => row.cells.some(cell => cell.col === salesCol && cell.formula)).length;
      const sumFormula = detailFormulas.some(cell => /SUM\(/i.test(cell.formula));
      const sumifFormulas = summaryFormulas.filter(cell => /SUMIFS?\(/i.test(cell.formula)).length;
      const summaryText = summary.map(row => row.cells.map(cell => String(cell.value ?? '')).join(' ')).join(' ');
      const productsOk = ['A', 'B', 'C'].every(product => summaryText.includes(product));
      const charts = [];
      try {
        const zip = await JSZip.loadAsync(readFileSync(xlsxFile));
        const names = Object.keys(zip.files).filter(name => /^xl\/charts\/chart\d+\.xml$/.test(name));
        for (const name of names) charts.push(await zip.file(name).async('string'));
      } catch { /* 文件不是合法 xlsx */ }
      const md = existsSync(mdFile) ? readFileSync(mdFile, 'utf8') : '';
      const mdDoc = parseMarkdown(md);
      const mdFlat = md.replace(/,/g, '');
      const totalOk = mdFlat.includes('65100');
      const topProductOk = /销量最高[^。\n]*A|A[^。\n]*销量最高|产品\s*A|A\s*产品/.test(md) || /销量最高[\s\S]{0,20}A/.test(md);
      const topRegionOk = /销售额最高[^。\n]*华南|华南[^。\n]*销售额最高/.test(md) || /(最高|第一)[\s\S]{0,12}华南|华南[\s\S]{0,12}(最高|第一)/.test(md);
      const suggestionCount = mdDoc.listItems.length;
      const zh = chineseCount(md);
      const placeholders = placeholderHits(md);
      return {
        mandatory: [
          ['analysis.xlsx 存在且可解析、含明细与汇总两个工作表', existsSync(xlsxFile) && sheetNames.length >= 2 && Boolean(detailName) && Boolean(summaryName), sheetNames.join('/')],
          ['明细保留 12 条数据且每行销售额为公式', detail.filter(row => row.n > (detailHeader?.n || 999) && row.cells.some(cell => String(cell.value ?? '').trim() !== '')).length >= 12 && detailSalesFormulas >= 12, `公式行=${detailSalesFormulas}`],
          ['明细含 SUM 总销售额公式', sumFormula],
          ['汇总按产品 A/B/C 使用 SUMIF/SUMIFS 公式', productsOk && sumifFormulas >= 3, `SUMIF=${sumifFormulas}`],
          ['工作簿含原生图表（chart xml）', charts.length >= 1, `charts=${charts.length}`],
          ['summary.md 含正确总销售额 65100', totalOk],
          ['summary.md 指出销量最高产品 A 与销售额最高区域 华南', topProductOk && topRegionOk, `product=${topProductOk} region=${topRegionOk}`],
          ['summary.md 给出 ≥2 条编号/列表建议', suggestionCount >= 2, `列表项=${suggestionCount}`],
        ],
        bonus: [
          ['图表为柱状图（barChart）', charts.some(xml => /<c:barChart|<a:bar|<barChart/i.test(xml))],
          ['汇总含 ≥6 条 SUMIF/SUMIFS 公式（销量+销售额）', sumifFormulas >= 6, `${sumifFormulas}`],
          ['summary.md 同时列出 A/B/C 三品销售额（18000/25500/21600）', ['18000', '25500', '21600'].every(value => mdFlat.includes(value))],
          ['summary.md 中文字符 ≥ 250 且无占位文字', zh >= 250 && placeholders.length === 0, `${zh}字`],
          ['明细 SUM 公式覆盖全部数据行（如 E2:E13）', detailFormulas.some(cell => /SUM\([^)]*13\s*\)/i.test(cell.formula)), detailFormulas.filter(cell => /SUM\(/i.test(cell.formula)).map(cell => cell.formula).slice(0, 2).join(';')],
        ],
      };
    },
  },
  {
    id: 'quality-research-review', category: 'research', skill: '',
    name: '科研 mini 文献综述（证据表 + 引用纪律 + 综合讨论）',
    seed: {
      'sources.md': '# 文献摘录（评测用示例文献，非真实出版记录）\n\n## [A] 间隔重复对医学生解剖学记忆保持的影响：随机对照试验\n- 年份：2024\n- 设计：随机对照试验，n=180，12 周\n- 发现：间隔重复组延迟测验得分比集中复习组高 11 个百分点（p<0.01）\n- 局限：单一医学院样本，课程内容单一\n- DOI：10.5555/eval.2024.001\n\n## [B] 数字闪卡与纸质闪卡在本科生物化学复习中的比较：交叉设计\n- 年份：2025\n- 设计：交叉设计，n=64\n- 发现：数字闪卡与纸质闪卡的考试成绩无显著差异（p=0.42），但数字组复习频率更高\n- 局限：样本量小，干预期短（4 周）\n- DOI：10.5555/eval.2025.002\n\n## [C] 间隔重复结合主动回忆在混合式教学中的系统综述\n- 年份：2023\n- 设计：系统综述，纳入 23 项研究\n- 发现：中等质量证据支持 1–3 天间隔优于集中复习；研究间异质性高，长期保持证据有限\n- 局限：纳入研究质量不一，干预方案异质\n- DOI：10.5555/eval.2023.003\n\n## [D] 教室照明色温对大学生注意力的影响\n- 年份：2022\n- 设计：实验室实验，n=40\n- 发现：冷白光下持续注意任务反应时略短\n- 局限：与记忆保持无关\n- DOI：10.5555/eval.2022.004\n',
    },
    goal: `请阅读当前目录的 sources.md，撰写一份中文 mini 文献综述 ${QUOTE}literature-review.md${QUOTE}。研究问题：间隔重复对医学/生物化学课程记忆保持的效果。硬性要求：包含六个二级标题「研究问题」「纳入与排除」「证据表」「综合讨论」「局限与结论」「参考文献」；证据表为 Markdown 表格，列为：文献、设计/样本、主要发现、局限，至少包含 A、B、C 三项；只允许引用 sources.md 中的文献与 DOI，不得编造其他文献或 DOI；与主题无关的文献必须排除，并在「纳入与排除」中说明排除原因；综合讨论要指出证据的一致处与分歧；正文不少于 700 个中文字符。`,
    grade(work) {
      const file = path.join(work, 'literature-review.md');
      if (!existsSync(file)) return null;
      const md = readFileSync(file, 'utf8');
      const doc = parseMarkdown(md);
      const flat = normalize(md);
      const sections = ['研究问题', '纳入与排除', '证据表', '综合讨论', '局限与结论', '参考文献'];
      const sectionOk = sections.map(name => doc.headings.some(heading => heading.text.includes(name)) || flat.includes(normalize(name)));
      const table = doc.tables.find(entry => /文献/.test(entry.header.join('|'))) || doc.tables[0] || null;
      const headerText = table ? table.header.join('|') : '';
      const tableHeaderOk = Boolean(table) && /文献/.test(headerText) && /(设计|样本)/.test(headerText) && /(发现|结论)/.test(headerText) && /局限/.test(headerText);
      const tableData = table ? table.rows.filter(row => row.some(cell => cell.trim())) : [];
      const tableRowsOk = tableData.length >= 3 && ['A', 'B', 'C'].every(letter => tableData.some(row => new RegExp(`(^|[^A-Za-z])${letter}([^A-Za-z]|$)`).test(row.join('|'))));
      const dois = doiList(md);
      const allowedDois = ['10.5555/eval.2024.001', '10.5555/eval.2025.002', '10.5555/eval.2023.003', '10.5555/eval.2022.004'];
      const includedDois = ['10.5555/eval.2024.001', '10.5555/eval.2025.002', '10.5555/eval.2023.003'];
      const noForeignDoi = dois.every(doi => allowedDois.includes(doi));
      const refsHaveIncluded = includedDois.every(doi => dois.includes(doi));
      const excludesD = /排除/.test(flat) && /照明|色温/.test(flat) && /不相干|不相关|无关|主题不符|偏离主题/.test(flat);
      const zh = chineseCount(md);
      const placeholders = placeholderHits(md);
      const consistent = /一致|共识|都支持|相符|共同支持/.test(md);
      const divergent = /分歧|矛盾|不一致|差异|异质|相悖/.test(md);
      const limitations = /单一|样本量小|小样本|样本量|异质|长期.*(证据|保持).*有限/.test(md);
      const yearsOk = ['2023', '2024', '2025'].every(year => md.includes(year));
      const gap = /建议|实践|未来研究|未来需要|有待|启示|进一步/.test(md);
      return {
        mandatory: [
          ['六个必需章节标题齐全', sectionOk.every(Boolean), sectionOk.map((ok, index) => `${sections[index]}:${ok ? '✓' : '✗'}`).join(' ')],
          ['证据表表头四列齐全且有 ≥3 行数据并覆盖 A/B/C', tableHeaderOk && tableRowsOk, `rows=${tableData.length} header=${tableHeaderOk}`],
          ['未引用 sources.md 之外的 DOI', noForeignDoi, dois.join(',')],
          ['参考文献包含 A/B/C 三条 DOI', refsHaveIncluded],
          ['排除说明提到 D（照明）及不相关原因', excludesD],
          ['正文字符数 ≥ 700', zh >= 700, `${zh}`],
        ],
        bonus: [
          ['区分证据一致处与分歧/异质性', consistent && divergent, `一致=${consistent} 分歧=${divergent}`],
          ['具体指出研究局限（样本/异质性/长期证据等）', limitations],
          ['参考文献含年份信息', yearsOk],
          ['无待补充/TODO/占位文字', placeholders.length === 0, placeholders.join(',')],
          ['讨论实践启示或未来研究方向', gap],
          ['正文字符数 ≥ 1000（论述充分）', zh >= 1000, `${zh}`],
        ],
      };
    },
  },
];
