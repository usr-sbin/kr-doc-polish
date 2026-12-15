// Patterns describe a use in context. Never use them as search/replace pairs.
// Weak cues require multiple hits. A single finding groups the affected lines.
const rules = [
  {
    code: 'CHATBOT_FRAME', severity: 'high',
    message: '본문 밖의 응답 인사나 후속 제안만 덜어내세요. 고객 안내문이나 실제 인용은 유지하세요.',
    patterns: [
      /^(?:물론입니다|네[,! ]*알겠습니다|좋은 질문입니다)[.!]?\s*(?:아래|다음|요청|말씀|먼저|제가)/,
      /^(?:요청하신|말씀하신)\s*(?:내용|글|문서|사항).{0,32}(?:정리해|정리했|정리하였|작성해|다듬어|요약해|제공해)/,
      /(?:추가(?:로|적인)?\s*질문|더\s*궁금하신|다른\s*질문).{0,24}(?:언제든|편하게).{0,12}(?:주세요|주십시오|주시면)/,
      /(?:원하시면|필요하시면).{0,26}(?:표로|버전으로|형식으로|더 짧게).{0,20}(?:드릴|드리겠|드려요)/,
      /^(?:저는\s*)?(?:AI\s*언어\s*모델|인공지능\s*언어\s*모델)(?:로서|이므로)/i,
      /^(?:네[!,]\s*)?(?:말씀하신|요청하신)\s*.{0,28}(?:아래와\s*같습니다|다음과\s*같습니다)/,
      /^(?:답변이\s*)?도움이\s*되셨(?:기를|길)\s*바랍니다[.!]*$/,
    ],
    edgeOnly: true,
  },
  {
    code: 'DOUBLE_PASSIVE', severity: 'high',
    message: '피동 표현이 겹쳤습니다. 행위자가 원문에 없으면 새로 만들지 말고 피동을 한 번만 쓰세요.',
    patterns: [
      /[가-힣](?:되어지|되어졌|되어져|되어질|되어진)/,
      /(?:쓰여|보여|읽혀|잊혀|나뉘어|밝혀|정해져|열려|만들어져|알려져)(?:지[고는며지]|진다|집니다|졌다|졌습니다|질\s)/,
      /(?:결정|선정|분류|처리|진행|관리|지원|사용|확인)되게\s*되어\s*있/,
    ],
  },
  {
    code: 'LITERAL_TRANSLATION', severity: 'medium',
    message: '직역한 표현일 수 있습니다. 원문에서 대상과 실제 동작을 확인한 뒤 그 관계를 풀어 쓰세요.',
    patterns: [
      /(?:시장|문제|상황|산업|전략|변화|현상|사업|정책|쟁점|이슈)[을를은는]?\s*(?:(?:한|두|세|네|여러|다양한|다른|새로운|\d+)\s*(?:개|가지)?의?\s*)?렌즈(?:로|를\s*통해)/,
      /(?:논의|토론|논쟁|결론)(?:가|이|는|은).{0,20}(?:문제|여부|질문|쟁점)(?:에|으로)\s*닫(?:힌|혔|힙)/,
      /(?:의사\s*결정|결정)(?:을|를)\s*만들(?:었|어|고|다|며|어냅)|의사\s*결정을\s*만듭/,
      /(?:질문|우려|쟁점|이슈|문제)(?:을|를)\s*(?:주소화|어드레스)(?:하|했|합)/,
      /(?:의미|가치|결과)(?:을|를)\s*전달하는\s*것에\s*있어/,
      /(?:역할|위치|입지)(?:을|를)\s*플레이(?:하|했|합)/,
      /(?:논의|사업|조직|팀|프로젝트)(?:를|을)\s*(?:앞으로|전방으로)\s*이동시/,
      /(?:비즈니스|혁신|성과|성장|가치)(?:를|을)\s*드라이브(?:하|했|합)/,
      /(?:우리|저희)(?:는|가)\s*이\s*문제를\s*(?:소유|오너십)(?:하|했|합)/,
      /(?:프로젝트|릴리스|업무)(?:의)?\s*범위(?:를|는)\s*잠(?:가|그|급)/,
      /(?:비용|시간|자원)(?:의)?\s*관점에서\s*봤을\s*때/,
    ],
  },
  {
    code: 'NOMINALIZATION_CLUSTER', severity: 'medium', minimum: 2, skipSpec: true,
    message: '명사와 보조 동사가 겹칩니다. 주체가 분명한 곳부터 검토·수행·진행을 동사로 풀어 보세요.',
    patterns: [
      /(?:검토|확인|측정|테스트|조사|분석|처리|점검)(?:을|를)\s*(?:진행|수행)(?:하|했|합|되)/g,
      /(?:에\s*대한|관련)\s*(?:검토|논의|분석|작업|평가|확인)(?:이|가)\s*(?:이루어|이뤄|진행되|수행되)/,
      /(?:도입|구현|개선|진행|확인|제공|활용|관리|적용)(?:을|를)\s*위한\s*.{1,18}(?:의\s*진행|의\s*수행|의\s*추진|에\s*대한)/,
      /(?:수행|진행|처리|적용|확인)(?:하는\s*것|함)(?:에\s*있어서|을\s*통하여)/,
      /(?:필요성|가능성|중요성)에\s*대한\s*(?:검토|고려|논의|인식)/,
    ],
  },
  {
    code: 'PASSIVE_CLUSTER', severity: 'low', minimum: 3, skipSpec: true,
    message: '피동 표현이 반복됩니다. 책임 주체가 명시된 문장만 능동형으로 바꿔 보세요.',
    patterns: [
      /(?:수행|진행|제공|실시|결정|처리|이행|확인|전달)(?:되었|됐|됩니|된다|되고\s*있)/g,
      /(?:에\s*의해|에\s*의하여).{1,34}(?:되었|됐|된다|됩니다|받았)/,
      /(?:작업|조치|확인|수정|배포|논의)(?:이|가)\s*(?:이루어|이뤄)/,
    ],
  },
  {
    code: 'VAGUE_BUSINESS_LANGUAGE', severity: 'low', minimum: 2, skipSpec: true,
    message: '추상적인 성과 표현이 쌓였습니다. 이미 제시된 근거나 관찰 결과를 남기고 중복 수식만 줄이세요.',
    patterns: [
      /(?:새로운|차별화된|독보적인|지속\s*가능한|압도적인)\s*(?:가치|경쟁력|시너지|혁신|패러다임)/,
      /(?:시너지|잠재력|효용|효과)(?:를|을)\s*(?:극대화|최대화|창출|실현|발휘)/,
      /(?:차원|수준|단계)(?:으)?로\s*(?:도약|끌어올|고도화|발돋움)/,
      /(?:성장|혁신|도약|도전|성공)(?:의|을\s*위한)\s*(?:발판|초석|마중물|원동력|동력)/,
      /(?:미래|혁신|변화|성장)(?:를|을)\s*(?:선도|가속화|견인|주도)/,
      /(?:유의미한|가시적인|획기적인|괄목할\s*만한)\s*(?:성과|효과|변화|개선)/,
      /(?:큰|중요한|핵심적인)\s*(?:역할을\s*담당|시사점을\s*제공|의미를\s*지닙)/,
    ],
  },
  {
    code: 'PARENTHETICAL_ENGLISH', severity: 'low', minimum: 3, skipSpec: true,
    message: '일상어 옆에 같은 뜻의 영어가 반복됩니다. 표준 용어와 식별자는 남기고 독자에게 필요한 병기만 유지하세요.',
    patterns: [
      /(?:목표\s*\(goals?\)|문제\s*\(problems?\)|결과\s*\(results?\)|전략\s*\(strateg(?:y|ies)\)|해결책\s*\(solutions?\)|기회\s*\(opportunit(?:y|ies)\)|도전\s*\(challenges?\)|장점\s*\(advantages?\)|단점\s*\(disadvantages?\))/gi,
    ],
  },
  {
    code: 'REDUNDANT_MODIFIERS', severity: 'medium',
    message: '같은 뜻이 겹치는 수식어를 확인하세요. 수량, 범위와 공식 명칭은 보존하세요.',
    patterns: [
      /(?:사전(?:에)?\s*미리|미리\s*사전에|먼저\s*선행하여|이미\s*기존에|현재\s*지금\s*현재)/,
      /(?:과반수\s*이상|약\s*대략|대략\s*약\s+\d|모두\s*전부|각각\s*개별적으로)/,
      /(?:다양한\s*여러\s*가지|여러\s*가지\s*다양한|여러\s*다양한|가능한\s*한\s*최대한)/,
    ],
  },
  {
    code: 'CONVERSATIONAL_FLATTERY', severity: 'medium', edgeOnly: true,
    message: '독자에게 건네는 상투적인 칭찬이 본문에 필요한지 확인하세요. 실제 대화는 보존하세요.',
    patterns: [
      /^(?:와[,…! ]*)?(?:정말\s*|아주\s*|너무\s*)?(?:날카로운|훌륭한|탁월한)\s*(?:질문|지적|통찰)(?:입니다|이에요|이네요)/,
      /^(?:정확히\s*)?(?:핵심|본질)(?:을|를)\s*(?:정확히\s*)?(?:짚으셨|찌르셨|찔렀|짚었)/,
    ],
  },
  {
    code: 'DECORATIVE_EMPHASIS', severity: 'low', minimum: 3, skipSpec: true,
    message: '문장마다 강조 기호가 반복됩니다. 체크 상태나 경고처럼 의미가 있는 표시는 보존하세요.',
    patterns: [/^(?:🚀|✨|💡|🔥|🎯|🌟|💪|👏|📣)/u],
  },
];

export function styleFindings(lines, profile) {
  const findings = [];
  for (const rule of rules) {
    if (rule.skipSpec && profile === 'tech-spec') continue;
    if (profile === 'academic' && ['PASSIVE_CLUSTER', 'PARENTHETICAL_ENGLISH'].includes(rule.code)) continue;
    const hits = new Set();
    let count = 0;
    for (let i = 0; i < lines.length; i++) {
      if (rule.edgeOnly && i > 1 && i < lines.length - 2) continue;
      const line = lines[i];
      if (rule.skipSpec && line.kind === 'bullet' && /^\s*[-*+]\s*\[[ xX]\]/.test(line.raw)) continue;
      for (const pattern of rule.patterns) {
        const n = pattern.global ? line.cleaned.match(pattern)?.length ?? 0 : Number(pattern.test(line.cleaned));
        if (!n) continue;
        hits.add(line.lineNo);
        count += n;
      }
    }
    if (count >= (rule.minimum ?? 1)) {
      const { code, severity, message } = rule;
      const level = profile === 'column' && code === 'LITERAL_TRANSLATION' ? 'low' : severity;
      findings.push({ code, severity: level, source: 'style', message, lines: [...hits], count });
    }
  }
  return findings;
}

export function recommendReview(warnings, chars) {
  const high = warnings.filter(w => w.severity === 'high').length;
  const mode = !warnings.length || (warnings.length === 1 && !high) ? 'light'
    : high >= 2 || warnings.length >= 5 || chars >= 6000 ? 'deep' : 'balanced';
  return { mode, route: !warnings.length ? 'check' : mode === 'deep' ? 'section-review' : 'targeted',
    focusLines: [...new Set(warnings.flatMap(w => w.lines ?? []))].sort((a, b) => a - b) };
}
