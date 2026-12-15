#!/usr/bin/env node
/**
 * Zero-dependency Korean Markdown/document diagnostic analyzer.
 * Detects AI boilerplate shells, clustered translationese/filler density,
 * mechanical bold-colon symmetry, register mixing, and uniform sentence rhythm
 * while respecting code blocks, tables, blockquotes, tech specs, and short docs.
 */

import { checkSize, parseCli, readDocument, redactFindings, runCli } from './cli.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recommendReview, styleFindings } from './style.mjs';
import { sourceTemplate } from './semantic.mjs';

const CLICHE_PATTERNS = [
  // Filler modifiers
  { category: 'filler_modifier', label: '효과적', regex: /효과적(?:인|으로|이다|입니다)/g },
  { category: 'filler_modifier', label: '다양한', regex: /다양한/g },
  { category: 'filler_modifier', label: '혁신적', regex: /혁신적(?:인|으로)/g },
  { category: 'filler_modifier', label: '핵심적', regex: /핵심적(?:인|으로)/g },
  { category: 'filler_modifier', label: '포괄적', regex: /포괄적(?:인|으로)/g },
  { category: 'filler_modifier', label: '최적의', regex: /최적의/g },
  { category: 'filler_modifier', label: '전반적인', regex: /전반적(?:인|으로)/g },
  // Translationese
  { category: 'translationese', label: '~을 통해/통한', regex: /(?:을|를)\s*통(?:해(?:서)?|한)/g },
  { category: 'translationese', label: '~하는 것이 중요', regex: /하는\s*것이\s*(?:매우\s*)?중요(?:합니다|해요|하다)/g },
  { category: 'translationese', label: '성공적으로', regex: /성공적으로/g },
  { category: 'translationese', label: '당신의', regex: /당신(?:의|은|이|을)/g },
  { category: 'translationese', label: '~할 수 있도록 돕', regex: /할\s*수\s*있도록\s*돕/g },
  { category: 'translationese', label: '~에 대한 ~가 이루어', regex: /에\s*대한\s*\S+\s*(?:이|가)\s*이루어/g },
  // Modern LLM over-intensifiers & formulaic abstractions (v1.1)
  { category: 'modern_ai_filler', label: '과잉 강조(엄격히/일절)', regex: /(?:엄격히\s*(?:준수|제한|관리)|일절\s*(?:접근|저장|수집|노출))/g },
  { category: 'modern_ai_filler', label: '안전하게 관리/보호', regex: /안전하게\s*(?:관리|보호|보관)/g },
  { category: 'modern_ai_filler', label: '추상 UX/신뢰도 미사여구', regex: /(?:쾌적한|안정적인)\s*사용자\s*경험|높은\s*보안\s*신뢰도/g },
  { category: 'modern_ai_filler', label: '격식 번역투(~하고자 한다)', regex: /(?:검토|제공|개선|도입)하고자\s*한다/g },
  { category: 'modern_ai_filler', label: '공허한 전략/기반', regex: /(?:핵심\s*전략|기반\s*마련|동시에\s*확보)/g },
  // Meta narration
  { category: 'meta_narration', label: '살펴보겠습니다', regex: /살펴보(?:겠|도록\s*하겠|자|아요)/g },
  { category: 'meta_narration', label: '알아보겠습니다', regex: /알아보(?:겠|도록\s*하겠|아요)/g },
  { category: 'meta_narration', label: '정리해 보겠습니다', regex: /정리해\s*보(?:겠|아요)/g },
];

const CONNECTOR_OPENER_REGEX = /^(또한|더\s*나아가|게다가|이를\s*통해|결론적으로|따라서|이와\s*함께|먼저|다음으로|마지막으로)[\s,]/;

const SHELL_INTRO_PATTERNS = [
  /오늘날\s*(?:빠르게|급변하는|디지털|현대)/,
  /빠르게\s*변화하는\s*(?:환경|시대|시장|기술|비즈니스|소프트웨어)/,
  /(?:현대|최근)\s*(?:비즈니스|소프트웨어|개발)\s*환경에서.*중요/,
];

const SHELL_OUTRO_PATTERNS = [
  /결론적으로[\s,].*(?:가치|중요|기대|도움|필수)/,
  /앞으로도\s*.*(?:기대됩니다|발전할\s*것입니다|기여할\s*것입니다|이어질\s*것입니다)/,
  /지금까지\s*.*(?:살펴보았습니다|알아보았습니다|정리해\s*보았습니다)/,
];

const ABSTRACT_TRIAD_REGEX =
  /(?:성능|품질|효율|보안|안정|확장|유지보수|신뢰|생산|편의|가용|유연)성?\s*,\s*[가-힣]{1,5}성\s*(?:,\s*|\s+및\s+)[가-힣]{1,5}성/g;

const ANTITHESIS_PATTERNS = [
  /단순(?:히|한)\s+[^.!?\n]{2,35}?(?:것을\s*넘어|아니라|그치지\s*않고)/g,
  /(?:자체보다|대응하는\s*것보다)\s+[^.!?\n]{4,35}/g,
  /뿐만\s*아니라\s+[^.!?\n]{4,35}?(?:중요|핵심|필수)/g,
];

const TEXTBOOK_ENUM_REGEX = /^(?:첫\s*번째로|두\s*번째로|세\s*번째로|네\s*번째로|마지막으로)[\s,]/;

const TEXTBOOK_MORAL_REGEX =
  /(?:중요하다는\s*(?:것을|점을)\s*(?:배웠다|깨달았다|체감|알게\s*되었다)|점을\s*체감(?:했다|한\s*경험이었다)|핵심임을\s*(?:확인했다|깨달았다|느꼈다)|안정성\s*확보\s*전략이기도\s*하다)/g;

const CLOSING_HEADING_REGEX = /(마무리|결론|맺음말|마치며|정리|Conclusion)/i;

const SPEC_SECTION_HEADING_REGEX =
  /(API|파라미터|매개변수|옵션|설정|명세|체크리스트|요구사항|환경\s*변수|인터페이스|스키마|필드|응답|요청|에러\s*코드|Parameters|Options|Checklist|Config|Env|Schema)/i;

const BOLD_COLON_BULLET_REGEX = /^\s*[-*+]\s+\*\*[^*]+\*\*\s*[:：]\s*\S+/;
const BULLET_LINE_REGEX = /^\s*(?:[-*+]|\d+[.)])\s+/;

function getHangulJongseong(ch) {
  if (!ch) return -1;
  const code = ch.charCodeAt(0);
  if (code < 0xac00 || code > 0xd7a3) return -1;
  return (code - 0xac00) % 28;
}

const POLITE_ENDING_REGEX =
  /(?:해요|예요|이에요|어요|아요|워요|줘요|봐요|와요|가요|써요|나요|져요|려요|여요|네요|죠|세요|게요|돼요|거예요|거든요|잖아요|래요|대요)$/;

const PLAIN_ENDING_REGEX =
  /(?:한다|하다|된다|이다|했다|였다|있다|없다|않다|는다|겠다|왔다|갔다|본다|준다|둔다|났다|됐다)$/;

const OUTLINE_NOUN_ENDINGS =
  /(?:예정|필요|가능|완료|금지|적용|유지|제외|검토|지원|반영|권장|불가|미정|설정|지정|갱신|완화|개선|확보|향상|마련|강화|축소|증가|감소|도입|제거|추가|수정|확인|구축|운영|관리|보장|준수)$/;

/**
 * Strip inline non-prose segments (inline code, URLs, quoted dialogue) from a single line.
 */
function cleanInlineForProse(line) {
  return line
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '') // images
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // links -> keep label
    .replace(/`[^`]+`/g, ' ') // inline code
    .replace(/"[^"]*"/g, ' ') // double-quoted text
    .replace(/“[^”]*”/g, ' ') // curly double-quoted text
    .replace(/‘[^’]*’/g, ' ')
    .replace(/(?:https?:\/\/|www\.)[^\s<>]+/g, ' ')
    .replace(/'[^']*'/g, ' ') // single-quoted text
    .replace(/\*\*([^*]+)\*\*/g, '$1') // bold markers
    .replace(/\*([^*]+)\*/g, '$1') // italic markers
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse markdown into structured lines while marking excluded blocks.
 */
export function parseMarkdownLines(text) {
  checkSize(text);
  const rawLines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  const parsed = [];

  let inFrontmatter = false;
  let inFence = false;
  let fenceChar = '';
  let inHtmlComment = false;
  let currentHeading = '';

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const lineNo = i + 1;
    const trimmed = line.trim();

    // YAML frontmatter at top of file
    if (i === 0 && trimmed === '---') {
      inFrontmatter = true;
      parsed.push({ lineNo, raw: line, kind: 'excluded', reason: 'frontmatter', heading: currentHeading });
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === '---' || trimmed === '...') {
        inFrontmatter = false;
      }
      parsed.push({ lineNo, raw: line, kind: 'excluded', reason: 'frontmatter', heading: currentHeading });
      continue;
    }

    // HTML comment blocks
    if (!inFence && trimmed.startsWith('<!--')) {
      if (!trimmed.includes('-->')) inHtmlComment = true;
      parsed.push({ lineNo, raw: line, kind: 'excluded', reason: 'comment', heading: currentHeading });
      continue;
    }
    if (inHtmlComment) {
      if (trimmed.includes('-->')) inHtmlComment = false;
      parsed.push({ lineNo, raw: line, kind: 'excluded', reason: 'comment', heading: currentHeading });
      continue;
    }

    // Fenced code blocks
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceChar = fenceMatch[1][0];
      } else if (fenceMatch[1][0] === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
      parsed.push({ lineNo, raw: line, kind: 'excluded', reason: 'code_block', heading: currentHeading });
      continue;
    }
    if (inFence) {
      parsed.push({ lineNo, raw: line, kind: 'excluded', reason: 'code_block', heading: currentHeading });
      continue;
    }

    // Blank line
    if (trimmed === '') {
      parsed.push({ lineNo, raw: line, kind: 'blank', heading: currentHeading });
      continue;
    }

    // Horizontal rule
    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      parsed.push({ lineNo, raw: line, kind: 'excluded', reason: 'hr', heading: currentHeading });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      parsed.push({ lineNo, raw: line, kind: 'excluded', reason: 'blockquote', heading: currentHeading });
      continue;
    }

    // Markdown table
    if (/^\|.*\|$/.test(trimmed)) {
      parsed.push({ lineNo, raw: line, kind: 'excluded', reason: 'table', heading: currentHeading });
      continue;
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      currentHeading = headingMatch[2].trim();
      parsed.push({ lineNo, raw: line, kind: 'heading', text: currentHeading, heading: currentHeading });
      continue;
    }

    // Bullet vs prose
    const isBullet = BULLET_LINE_REGEX.test(line);
    const isBoldColonBullet = BOLD_COLON_BULLET_REGEX.test(line);
    const cleaned = cleanInlineForProse(line.replace(BULLET_LINE_REGEX, ''));

    parsed.push({
      lineNo,
      raw: line,
      kind: isBullet ? 'bullet' : 'prose',
      isBoldColonBullet,
      cleaned,
      heading: currentHeading,
    });
  }

  return parsed;
}

function detectProfile(text, parsedLines) {
  const headingsText = parsedLines
    .filter((l) => l.kind === 'heading')
    .map((l) => l.text)
    .join(' ');
  const codeBlockLines = parsedLines.filter((l) => l.reason === 'code_block').length;
  const inlineCodeCount = (text.match(/`[^`]+`/g) || []).length;
  if (/(?:^|\s)(?:논문\s*초록|연구\s*초록|Abstract|학술\s*초록)(?:\s|$|[:：])/i.test(headingsText)) return 'academic';
  if (/(?:^|[\s\[])(?:칼럼|에세이|기고문)(?:\s|$|[:：\]])/.test(headingsText)) return 'column';

  let techScore = 0;
  let bizScore = 0;
  let blogScore = 0;

  // Strong title/heading signals
  if (/(명세서?|PRD|RFC|README|API\s*(?:명세|스펙|파라미터)|아키텍처\s*설계|장애\s*보고서|Quick\s*Start)/i.test(headingsText)) {
    techScore += 5;
  }
  if (/(기획서|제안서|보고서|기대\s*효과|추진\s*일정|도입\s*배경|의사결정|실행\s*계획)/.test(headingsText)) {
    bizScore += 5;
  }
  if (/(트러블슈팅|적용기|회고|삽질|배운\s*점|마치며)/.test(headingsText)) {
    blogScore += 5;
  }

  // Structural & body signals
  if (codeBlockLines >= 4 || inlineCodeCount >= 8) techScore += 4;
  if (/(엔드포인트|파라미터|스키마|HTTP\s*\d{3}|인터페이스|환경\s*변수)/i.test(text)) {
    techScore += 2;
  }
  if (/(기대\s*효과|추진\s*일정|예산|KPI|도입\s*배경|매출|비용)/.test(text)) {
    bizScore += 2;
  }
  if (/(트러블슈팅|적용기|회고|경험을\s*공유|블로그|겪은|삽질)/.test(text)) {
    blogScore += 2;
  }

  const maxScore = Math.max(techScore, bizScore, blogScore);
  if (maxScore < 3) return 'general';
  if (blogScore === maxScore && blogScore > techScore) return 'tech-blog';
  if (bizScore === maxScore && bizScore > techScore) return 'business-doc';
  if (techScore === maxScore) return 'tech-spec';
  if (bizScore >= blogScore) return 'business-doc';
  return 'tech-blog';
}

function splitKoreanSentences(activeLines) {
  const sentences = [];
  for (const item of activeLines) {
    if (!item.cleaned) continue;
    const parts = item.cleaned
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 6);
    for (const part of parts) {
      sentences.push({ lineNo: item.lineNo, kind: item.kind, text: part });
    }
  }
  return sentences;
}

function classifyRegister(sentenceText) {
  const trimmed = sentenceText.replace(/[.!?)\]]+$/, '').trim();
  if (trimmed.length < 2) return 'unknown';

  // Formal (합쇼체): ~습니다 / ~ㅂ니다 / ~습니까 / ~ㅂ니까
  if (trimmed.endsWith('니다') || trimmed.endsWith('니까')) {
    const prevChar = trimmed[trimmed.length - 3];
    const jong = getHangulJongseong(prevChar);
    if (prevChar === '습' || prevChar === '십' || jong === 17) {
      return 'formal';
    }
  }

  // Polite (해요체)
  if (POLITE_ENDING_REGEX.test(trimmed)) return 'polite';

  // Plain (평서체): explicit endings, ~ㄴ다 (jongseong 4), or past tense ~ㅆ다 (jongseong 20)
  if (PLAIN_ENDING_REGEX.test(trimmed)) return 'plain';
  if (trimmed.endsWith('다') && trimmed.length >= 3) {
    const prevChar = trimmed[trimmed.length - 2];
    const prevJong = getHangulJongseong(prevChar);
    if (prevJong === 4 || prevJong === 20) return 'plain';
  }

  // Outline (개조식): ~함/~됨/~임/~음 (jongseong 16 = ㅁ) or outline nouns
  const lastChar = trimmed[trimmed.length - 1];
  if (getHangulJongseong(lastChar) === 16 || OUTLINE_NOUN_ENDINGS.test(trimmed)) {
    return 'outline';
  }

  return 'unknown';
}

export function analyzeDocument(text, options = {}) {
  return analyzeParsedDocument(text, parseMarkdownLines(text), options);
}

export function analyzeParsedDocument(text, parsed, options = {}) {
  checkSize(text);
  const profile = options.profile && options.profile !== 'auto'
    ? options.profile
    : detectProfile(text, parsed);

  const activeLines = parsed.filter((l) => l.kind === 'prose' || l.kind === 'bullet');
  const proseLines = parsed.filter((l) => l.kind === 'prose');
  const bulletLines = parsed.filter((l) => l.kind === 'bullet');

  const proseTextAll = activeLines.map((l) => l.cleaned).join(' ');
  const proseChars = proseTextAll.replace(/\s+/g, '').length;
  const sentences = splitKoreanSentences(activeLines);
  const narrativeSentences = sentences.filter((s) => s.kind === 'prose');
  const outlineRatio = activeLines.length > 0 ? bulletLines.length / activeLines.length : 0;

  // Short / outline gate (Constraint #3): 450 non-space Korean chars ≈ 600+ chars with spaces
  const statsEnabled = proseChars >= 450 && sentences.length >= 10 && outlineRatio <= 0.7;

  const warnings = [];
  const infos = [];

  // 1. Cliché & Translationese hits (line-by-line on active cleaned lines)
  const clicheHits = [];
  for (const item of activeLines) {
    for (const pat of CLICHE_PATTERNS) {
      const matches = item.cleaned.match(pat.regex);
      if (!matches) continue;
      for (const matched of matches) {
        clicheHits.push({
          lineNo: item.lineNo,
          category: pat.category,
          label: pat.label,
          matched,
        });
      }
    }
  }
  const clicheDensityPer1k = proseChars > 0 ? Number(((clicheHits.length / proseChars) * 1000).toFixed(2)) : 0;

  if (statsEnabled) {
    if (clicheHits.length >= 4 && clicheDensityPer1k >= 4.0) {
      warnings.push({
        code: 'CLICHE_CLUSTER',
        message: `AI 상투어·번역투·과잉 강조어가 1,000자당 ${clicheDensityPer1k}회(총 ${clicheHits.length}회)로 몰려 있습니다. 개별 치환보다 빈 수식어 삭제와 문장 구조 압축을 권장합니다.`,
        lines: [...new Set(clicheHits.map((h) => h.lineNo))],
        details: clicheHits.slice(0, 12),
      });
    }
  } else {
    // Short / outline doc: flag when translationese + modern AI fillers cluster >= 3 (or severe translationese >= 2)
    const severeHits = clicheHits.filter((h) => h.category === 'translationese');
    const modernHits = clicheHits.filter((h) => h.category === 'modern_ai_filler');
    if (severeHits.length >= 2 || severeHits.length + modernHits.length >= 4) {
      const combined = [...severeHits, ...modernHits];
      warnings.push({
        code: 'SHORT_DOC_TRANSLATIONESE',
        message: `문서 내에 번역투·AI 상투어가 ${combined.length}회 반복되었습니다.`,
        lines: [...new Set(combined.map((h) => h.lineNo))],
        details: combined,
      });
    }
  }

  // 1b. Abstract 3-way noun triad (e.g., "성능, 확장성, 보안성")
  const triadHits = [];
  for (const item of activeLines) {
    const matches = [...item.cleaned.matchAll(ABSTRACT_TRIAD_REGEX)];
    for (const m of matches) {
      triadHits.push({ lineNo: item.lineNo, matched: m[0] });
    }
  }
  if (triadHits.length > 0) {
    warnings.push({
      code: 'ABSTRACT_TRIAD',
      message: `추상 명사 3단 나열(${triadHits.map((t) => `"${t.matched}"`).join(', ')})이 감지되었습니다. 공허한 추상어 묶음 대신 구체적 변경 효과 1~2개로 좁히세요.`,
      lines: triadHits.map((t) => t.lineNo),
    });
  }

  // 1c. Antithesis cliché ("단순히 A가 아니라 B", "A 자체보다 B") (v1.2)
  const antithesisHits = [];
  for (const item of activeLines) {
    for (const pat of ANTITHESIS_PATTERNS) {
      const matches = [...item.cleaned.matchAll(pat)];
      for (const m of matches) {
        antithesisHits.push({ lineNo: item.lineNo, matched: m[0].trim() });
      }
    }
  }
  if (antithesisHits.length >= 2) {
    warnings.push({
      code: 'ANTITHESIS_CLICHE',
      message: `"단순히 A가 아니라 B / A보다 B" 반전 대구 구문이 ${antithesisHits.length}회 반복됩니다. 직설적인 사실 문장으로 바꾸세요.`,
      lines: [...new Set(antithesisHits.map((h) => h.lineNo))],
      details: antithesisHits,
    });
  }

  // 1d. Textbook sequence enumeration ("첫 번째로 ... 두 번째로 ... 마지막으로") (v1.2)
  const enumHits = [];
  for (const item of proseLines) {
    if (TEXTBOOK_ENUM_REGEX.test(item.cleaned)) {
      enumHits.push({ lineNo: item.lineNo, opener: item.cleaned.match(TEXTBOOK_ENUM_REGEX)[0].trim() });
    }
  }
  if (enumHits.length >= 3) {
    warnings.push({
      code: 'TEXTBOOK_ENUMERATION',
      message: `교과서식 서수 나열(${enumHits.map((e) => e.opener).join(' → ')})이 반복됩니다. 소제목·단계 구분이나 자연스러운 인과 연결로 풀어보세요.`,
      lines: enumHits.map((e) => e.lineNo),
    });
  }

  // 1e. Generic textbook moral endings ("중요하다는 것을 배웠다", "점을 체감했다", "핵심임을 확인했다") (v1.2)
  const moralHits = [];
  for (const item of activeLines) {
    const matches = [...item.cleaned.matchAll(TEXTBOOK_MORAL_REGEX)];
    for (const m of matches) {
      moralHits.push({ lineNo: item.lineNo, matched: m[0] });
    }
  }
  if (moralHits.length >= 1) {
    warnings.push({
      code: 'TEXTBOOK_MORAL',
      message: `추상적인 교과서 교훈 문구(${moralHits.map((m) => `"${m.matched}"`).join(', ')})가 감지되었습니다. 실제 재발 방지 액션이나 구체적 기술 판단 기준으로 바꾸세요.`,
      lines: [...new Set(moralHits.map((m) => m.lineNo))],
    });
  }

  // 2. Boilerplate Shell Intros & Outros (first 2 & last 2 non-heading active lines)
  const firstLines = activeLines.slice(0, 2);
  for (const item of firstLines) {
    if (SHELL_INTRO_PATTERNS.some((re) => re.test(item.cleaned))) {
      warnings.push({
        code: 'SHELL_INTRO',
        message: `도입부(L${item.lineNo})에 AI 특유의 추상적 껍데기 문장이 있습니다. 치환보다 삭제 후 본론 진입을 권장합니다.`,
        lines: [item.lineNo],
      });
      break;
    }
  }
  const lastLines = activeLines.slice(-2);
  for (const item of lastLines) {
    if (SHELL_OUTRO_PATTERNS.some((re) => re.test(item.cleaned))) {
      warnings.push({
        code: 'SHELL_OUTRO',
        message: `마무리(L${item.lineNo})에 정보 없는 AI 요약 껍데기가 있습니다. 삭제하거나 구체적 다음 행동(Next Step)으로 교체하세요.`,
        lines: [item.lineNo],
      });
      break;
    }
  }

  // 2b. Closing section fact-echo detector (v1.1: catches AI "마무리" parroting earlier sections)
  const sections = [];
  let curSection = { heading: '', lines: [] };
  for (const item of parsed) {
    if (item.kind === 'heading') {
      if (curSection.heading || curSection.lines.length > 0) sections.push(curSection);
      curSection = { heading: item.text, lines: [] };
    } else if (item.kind === 'prose' || item.kind === 'bullet') {
      curSection.lines.push(item);
    }
  }
  if (curSection.heading || curSection.lines.length > 0) sections.push(curSection);

  const nonTitleSections = sections.filter((s) => s.lines.length > 0);
  if (nonTitleSections.length >= 3) {
    const lastSec = nonTitleSections[nonTitleSections.length - 1];
    if (CLOSING_HEADING_REGEX.test(lastSec.heading)) {
      const extractKeyTokens = (lines) => {
        const joined = lines.map((l) => l.raw).join(' ');
        const matches = joined.match(
          /`[^`]+`|\b(?:[A-Z][A-Za-z0-9]{2,}|v?\d+(?:[.,]\d+)*(?:%|ms|초|분|시간|일|건|회|차))\b/g
        ) || [];
        return new Set(matches.map((t) => t.replace(/`/g, '').trim()));
      };
      const earlierTokens = extractKeyTokens(nonTitleSections.slice(0, -1).flatMap((s) => s.lines));
      const closingTokens = extractKeyTokens(lastSec.lines);
      const echoed = [...closingTokens].filter((t) => earlierTokens.has(t));
      const echoRatio = closingTokens.size > 0 ? echoed.length / closingTokens.size : 0;

      if (echoed.length >= 4 && echoRatio >= 0.6) {
        warnings.push({
          code: 'CLOSING_ECHO',
          message: `마지막 섹션("${lastSec.heading}")이 앞 본문의 핵심 수치·용어(${echoed.slice(0, 6).join(', ')})를 그대로 재탕하고 있습니다. 요약 반복을 지우고 다음 행동(검증·일정)만 남기세요.`,
          lines: lastSec.lines.map((l) => l.lineNo),
          echoedTokens: echoed,
        });
      }
    }
  }
  const connectorHits = [];
  for (const item of proseLines) {
    const m = item.cleaned.match(CONNECTOR_OPENER_REGEX);
    if (m) {
      connectorHits.push({ lineNo: item.lineNo, connector: m[1] });
    }
  }
  if (statsEnabled && connectorHits.length >= 3) {
    const connDensity = Number(((connectorHits.length / proseChars) * 1000).toFixed(2));
    if (connDensity >= 2.2) {
      warnings.push({
        code: 'CONNECTOR_OVERUSE',
        message: `문단 첫머리 연결어(${connectorHits.map((c) => c.connector).join(', ')})가 반복됩니다(${connectorHits.length}회). 연결어를 빼고 문장만으로 이어보세요.`,
        lines: connectorHits.map((c) => c.lineNo),
      });
    }
  }

  // 4. Mechanical Bold-Colon Bullet Symmetry (Exempt tech-spec & spec headings!)
  if (profile !== 'tech-spec') {
    let streak = [];
    const flushStreak = () => {
      if (streak.length >= 4) {
        const heading = streak[0].heading || '';
        if (!SPEC_SECTION_HEADING_REGEX.test(heading)) {
          warnings.push({
            code: 'MECHANICAL_BOLD_COLON_LIST',
            message: `L${streak[0].lineNo}~L${streak[streak.length - 1].lineNo}에 "**키워드**: 설명" 불릿이 ${streak.length}개 연속 반복됩니다. 일부를 산문이나 표로 변주해 기계적 대칭을 깨보세요.`,
            lines: streak.map((s) => s.lineNo),
          });
        }
      }
      streak = [];
    };

    for (const item of parsed) {
      if (item.kind === 'bullet' && item.isBoldColonBullet) {
        streak.push(item);
      } else if (item.kind !== 'blank') {
        flushStreak();
      }
    }
    flushStreak();
  }

  // 5. Register (어조) Consistency (excluding quotes, code, and outline bullets)
  const registerCounts = { formal: 0, polite: 0, plain: 0, outline: 0, unknown: 0 };
  const registerLines = { formal: [], polite: [], plain: [] };
  for (const s of sentences) {
    const reg = classifyRegister(s.text);
    registerCounts[reg]++;
    if (reg === 'formal' || reg === 'polite' || reg === 'plain') {
      registerLines[reg].push(s.lineNo);
    }
  }

  const narrativeRegEntries = [
    ['formal', registerCounts.formal],
    ['polite', registerCounts.polite],
    ['plain', registerCounts.plain],
  ].sort((a, b) => b[1] - a[1]);

  const totalNarrativeReg = narrativeRegEntries.reduce((acc, [, c]) => acc + c, 0);
  const dominantRegister =
    totalNarrativeReg > 0
      ? narrativeRegEntries[0][0]
      : registerCounts.outline > 0
        ? 'outline'
        : 'unknown';

  if (totalNarrativeReg >= 4) {
    const [primaryName, primaryCount] = narrativeRegEntries[0];
    const [secondaryName, secondaryCount] = narrativeRegEntries[1];
    const secondaryRatio = secondaryCount / totalNarrativeReg;
    const minRatio = statsEnabled ? 0.15 : 0.25;

    if (secondaryCount >= 2 && secondaryRatio >= minRatio) {
      warnings.push({
        code: 'REGISTER_MIXING',
        message: `문서 내 어조가 혼용되어 있습니다(주 어조: ${primaryName} ${primaryCount}문장 / 혼용: ${secondaryName} ${secondaryCount}문장). 주 어조(${primaryName})로 통일하세요.`,
        lines: registerLines[secondaryName],
      });
    }
  }

  // 6. Sentence-Length Rhythm Uniformity & Long Compound-Sentence Wall (v1.1)
  let rhythm = null;
  if (statsEnabled && narrativeSentences.length >= 6) {
    const lengths = narrativeSentences.map((s) => s.text.replace(/\s+/g, '').length);
    const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length;
    const variance = lengths.reduce((a, b) => a + (b - mean) ** 2, 0) / lengths.length;
    const std = Math.sqrt(variance);
    const cv = mean > 0 ? std / mean : 1;
    rhythm = {
      sentenceCount: lengths.length,
      meanChars: Number(mean.toFixed(1)),
      cv: Number(cv.toFixed(3)),
    };
    if (mean >= 55) {
      warnings.push({
        code: 'LONG_SENTENCE_WALL',
        message: `산문 문장이 전반적으로 너무 깁니다(공백 제외 평균 ${rhythm.meanChars}자). 복문("~하여 ~하고 ~할 수 있다")을 2문장으로 쪼개 호흡을 만드세요.`,
        lines: narrativeSentences
          .filter((_, i) => lengths[i] >= 55)
          .map((s) => s.lineNo),
      });
    }
    // Uniform sentence length is normal in crisp Korean business/spec reports;
    // only flag in narrative blogs or as a corroborating signal alongside other AI warnings.
    if (narrativeSentences.length >= 8 && cv < 0.22 && mean >= 32 && (profile === 'tech-blog' || warnings.length > 0)) {
      warnings.push({
        code: 'UNIFORM_RHYTHM',
        message: `산문 문장 길이가 매우 균일합니다(평균 ${rhythm.meanChars}자, 변동계수 ${rhythm.cv}). 짧은 단정문과 설명문을 섞어 호흡에 변화를 주세요.`,
        lines: narrativeSentences.map((s) => s.lineNo),
      });
    }
  }

  if (!statsEnabled) {
    infos.push({
      code: 'STATS_GATE_DISABLED',
      message: `문서 분량(${proseChars}자, ${sentences.length}문장) 또는 개조식 비율(${Math.round(outlineRatio * 100)}%)로 인해 통계 기반 휴리스틱(밀도/리듬)을 비활성화했습니다.`,
    });
  }

  warnings.push(...styleFindings(activeLines, profile));
  for (const item of warnings) item.severity ??= 'medium';
  return {
    status: warnings.length === 0 ? 'pass' : 'needs_polish',
    recommendation: recommendReview(warnings, proseChars),
    profile,
    dominantRegister,
    statsEnabled,
    metrics: {
      proseChars,
      sentenceCount: sentences.length,
      outlineRatio: Number(outlineRatio.toFixed(2)),
      clicheHits: clicheHits.length,
      clicheDensityPer1k,
      registerCounts,
      rhythm,
    },
    warnings,
    infos,
  };
}

// CLI entrypoint
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) runCli((args) => {
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node scripts/analyze_doc.mjs <file.md> [--profile auto|tech-spec|business-doc|tech-blog|academic|column|general] [--redact] [--semantic-template]');
    return;
  }
  const { positional, values: { profile, redact, 'semantic-template': template } } = parseCli(args, 1);
  const text = readDocument(positional[0]);
  if (template) {
    console.log(JSON.stringify(sourceTemplate(text, parseMarkdownLines(text), redact)));
    return;
  }
  const result = analyzeDocument(text, { profile });
  const output = redact ? {
    status: result.status, statsEnabled: result.statsEnabled, recommendation: result.recommendation,
    warnings: redactFindings(result.warnings), infos: redactFindings(result.infos),
  } : result;
  console.log(JSON.stringify(output, null, 2));
});
