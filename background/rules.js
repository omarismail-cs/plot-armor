// The spoiler rules that need no AI: title and name matching, safe topics, clear spoilers, and how risky a text looks.
// `handleSemanticCheck` in background.js decides what to do with the answers.

const DETECTOR_VERSION = "v15.22";
const SPOILER_CONFIDENCE_THRESHOLD = 0.58;
const MIN_CONFIDENCE_FLOOR = 0.4;

const SIGNAL_PATTERNS = {
  majorSpoilerCues:
    /\b(dies|death|kill(?:s|ed|ing)?|killed|murder(?:ed|s)|shot|shooting|assassinated|betray(?:ed|al)|ending|finale|resurrection|returns?|was behind|turns out|secret identity|twist|fate|killed off|identity is revealed|reveal(?:s|ed|ing)?|impersonates?|frame(?:[ds]|-?up|\s+job)|(?<!\b(?:same|one|every|each|a|the|this|that|first|last|single)\s+)frame|exposes?|reconcile(?:s|d)?|reopen(?:s|ed)?|incarcerated|imprisoned|collapse(?:d)?|fails?|abandon(?:ed|s)?|leaves?|written out|turning point|breakthrough|acquire(?:s|d)?|multiversal|multiverse(?!\s+of\s+madness)|other universes|universes|variants?|sacred timeline|citadel|timeline breaks|branch\s+timelines?|earlier timelines|time heist|infinity stones|passes the shield|stays in the past|forgets?|forgot|forgetting|deceiv(?:e(?:s|d)?|ing)|disguised|regains?|suppress(?:ed|es|ing)?|steps into|reshapes?|genosha|cali\s+cartel|escapes?|escaped|escaping|consolidat\w*|hideouts?|sandworm|duel(?:ing|s)?|fight(?:s|ing)?|rifts?|kneel(?:s|ed|ing)?|reunites?|reunited|canon events|cliffhanger|spider[- ]society|spider[- ]people|wall[- ]crawlers?|alternate\s+Peter|Peter Parkers)\b/i,
  outcomeArcCues:
    /\b(eventually|end(?:s|ed)? with|in the finale|years later|throughout the series|turning point|core turning point|written out|reconcile(?:s|d)?|reopen(?:s|ed)?|fails?|collapse(?:d)?|abandon(?:ed|s)?|acquire(?:s|d)?)\b/i,
  relationshipReveal:
    /\b(is|was|turns out to be|revealed to be)\b.{0,40}\b(mother|father|brother|sister|son|daughter|parent|half-brother|half-sister|wife|husband)\b/i,
  twistIdentity:
    /\b(real identity|true identity|is actually|was actually|double life|secretly)\b/i,
  // Note: "costume" intentionally omitted — phrases like "in the Daredevil costume"
  // are plot-shaped (TC#1) and must not bypass escalation via this channel.
  nonSpoilerContext:
    /\b(cast|casting|production|development|filming|designer|ratings|rotten tomatoes|metacritic|review|critical consensus|release|soundtrack|music|announced|joined the cast|portray|portrayed|reception|netflix|disney|hulu|amazon|apple tv|streaming|license|licens(?:ing|ed)|rights|renewed|showrunner|executive producer|distribution|distributor|broadcast|premiere|parental controls|home media|blu.ray|dvd|box set|season order|episode count|budget|filming location|spin.?off|crossover|cameo|directed by|written by|created by|co-?created by|starring|airs?(?:\s+on|\s+every|\s+at)?|air date|time slot|runtime|viewership|scheduling)\b/i,
  // Schedule / review / credits phrasing — safe to skip LLM on social feeds when no plot cues.
  reviewMetaDiscussion:
    /\b(directed by|written by|created by|co-?created by|starring|airs?(?:\s+on|\s+every|\s+at)?|air(?:s|ed|ing)?\s+(?:on|at|every)|air date|time slot|runtime|episode guide|season finale review|series finale review|finale review|episode review|spoiler[- ]free review|no plot spoilers|reviewers? (?:praised|noted|said|wrote)|critical reception|viewership (?:for|of)|renewed for (?:a )?(?:second|third|fourth|fifth) season|timeslot|time slot)\b/i,
  castingAnnouncement:
    /\b(announced that|was cast as|joined the cast|renewed for|return(?:s|ed) for|guest appearance|showrunner|executive producer|prior commitments|writers? for|fbi agent|season one returners|in june|in july|in september|in november)\b/i,
  // Speculative/leak language — cancels casting/production hard-allows and forces LLM evaluation.
  // "spotted on set", "reportedly returning as X", "seemingly appear" reveal character presences
  // in unaired content and should NOT be treated as safe casting announcements.
  speculativeLeak:
    /\b(seemingly|reportedly|apparently|supposedly|rumou?rs?|rumou?ring|circulating|spotted on set|leaked|unconfirmed|allegedly|sources say|according to sources|we'?ll have|we will have|return(?:s|ing)? as|appearing as|appearing in|will appear|appear(?:s|ing)?\s+in|returning for future episodes?)\b/i,
  originRevealCue:
    /\b(villain origin story|origin story|how (?:he|she|they) got (?:that|the) (?:scar|scars)|(?:scar|scars)\b.{0,20}\b(origin|backstory)|jumping off a cliff|fell off a cliff)\b/i,
};
const DEATH_CUE_REGEX =
  /\b(dies|die|death|kill(?:s|ed|ing)?|killed|murdered|slain|executed|fatal|killed off|shot|shooting|assassinated)\b/i;

/** "kills it in every scene" / "killing it" — praise, not a death. Removed before cue checks. */
function stripFigurativeKillIt(text) {
  return String(text || "").replace(/\bkill(?:s|ed|ing)?\s+it\b/gi, " ");
}

/** "killed my confidence" etc. — not character death. */
function isFigurativeKilledContext(text) {
  const t = String(text || "");
  return (
    /\bkilled\b/i.test(t) &&
    /\b(?:my|your|his|her|their)\s+(?:confidence|hope|vibe|motivation|passion|joy|mood|spirit|enthusiasm|curiosity|interest|dreams?|self-esteem|ego|grades|curve)\b/i.test(
      t
    )
  );
}

/** "first film to be shot for ScreenX" / "realistic shot at $2B" — not gun violence. */
function isNonViolentShotContext(text) {
  const t = String(text || "");
  if (/\bfirst (?:film|movie|show|series|episode) to be shot\b/i.test(t)) return true;
  if (/\b(?:be |being |was |were )?shot for\b/i.test(t)) return true;
  if (/\bshot on (?:location|stage|a soundstage)\b/i.test(t)) return true;
  if (/\b(?:filming|production|camera tests?)\b/i.test(t) && /\bshot\b/i.test(t)) return true;
  if (/\b(?:realistic|legitimate|good|fair|decent|long|outside|slim)\s+shot at\b/i.test(t)) return true;
  if (/\b(?:has|have|had)\s+a\s+(?:realistic|legitimate|good|fair|decent|long|outside|slim\s+)?shot at\b/i.test(t)) return true;
  if (/\bshot at\s+\$?\d/i.test(t)) return true;
  if (/\bshot at\s+(?:\d[\d,.]*\s+)?(?:billion|million)\b/i.test(t)) return true;
  return false;
}

/** Box office / gross speculation — not plot. */
function isBoxOfficeDiscussionContext(text) {
  const t = String(text || "");
  if (/\b(?:box office|worldwide gross|domestic gross|opening weekend|presales|ticket sales|theatrical run)\b/i.test(t)) {
    return true;
  }
  if (/\b\d[\d,.]*\s*(?:billion|million)\s+worldwide\b/i.test(t)) return true;
  if (/\$\d[\d,.]*\s*(?:billion|million)\b/i.test(t)) return true;
  return isNonViolentShotContext(t) && /\b(?:billion|million|worldwide|gross|office)\b/i.test(t);
}

/** Plot-shaped cues that veto every deterministic hard-allow below. */
function hasPlotRevealCue(text) {
  return (
    SIGNAL_PATTERNS.relationshipReveal.test(text) ||
    SIGNAL_PATTERNS.twistIdentity.test(text) ||
    SIGNAL_PATTERNS.speculativeLeak.test(text) ||
    hasOriginRevealCue(text)
  );
}

function canHardAllowBoxOfficeDiscussion(text) {
  const t = String(text || "");
  if (!isBoxOfficeDiscussionContext(t)) return false;
  // Opening-weekend / gross chatter about another title is not plot for protected shows.
  if (hasPlotRevealCue(t)) return false;
  if (hasFutureAppearanceInText(t)) return false;
  if (
    /\b(dies|killed|murdered|death of|killed off|betray(?:ed|al)|twist|secret identity|first look|footage from|side[\s-]by[\s-]side)\b/i.test(
      t
    )
  ) {
    return false;
  }
  return true;
}

/** ScreenX / IMAX / format & exhibition news — not plot. */
function isExhibitionFormatProductionContext(text) {
  return /\b(screen\s*x|screenx|imax|dolby(?: cinema| vision| atmos)?|panavision|70mm|270[\s-]?degree|select sequences will expand|filmed for|first (?:film|movie) to be shot|official\s+(?:screen\s*x\s+)?trailer)\b/i.test(
    String(text || "")
  );
}

function canHardAllowProductionExhibition(text) {
  const t = String(text || "");
  if (!isExhibitionFormatProductionContext(t)) return false;
  if (hasPlotRevealCue(t)) return false;
  if (hasFutureAppearanceInText(t)) return false;
  if (/\b(dies|killed|murdered|death of|killed off|betray(?:ed|al)|twist|secret identity)\b/i.test(t)) {
    return false;
  }
  return true;
}

const SPORTS_EVENT_REGEX =
  /\b(championship|finals|playoffs?|playoff game|super bowl|world series|stanley cup|march madness|nba|nfl|mlb|nhl|mls|ncaa|premier league|champions league|olympics|gold medal|regular season|all-star|mvp|draft night|game \d)\b/gi;

const SPORTS_TEAM_REGEX =
  /\b(knicks|lakers|celtics|warriors|nets|bulls|heat|bucks|sixers|76ers|nuggets|suns|mavericks|mavs|rockets|spurs|clippers|timberwolves|grizzlies|pelicans|hawks|hornets|magic|pistons|pacers|cavaliers|cavs|raptors|wizards|thunder|blazers|kings|jazz|yankees|dodgers|red sox|mets|phillies|chiefs|eagles|cowboys|patriots|49ers|steelers|ravens|packers|lions|bills|dolphins)\b/gi;

const SPORTS_FRAMING_REGEX =
  /\b(your team|my team|our team|won the game|lost the game|winning the championship|blowout|overtime|final score|point guard|quarterback|touchdown|home run)\b/gi;

/**
 * Live sports / NBA-NFL commentary — not TV-plot discussion.
 * Needs two distinct sports signals: a lone "heat", "kings" or "finals" is as
 * likely to be about a shielded title as about a game.
 */
function isSportsCommentaryContext(text) {
  const t = String(text || "");
  const signals = new Set();
  for (const regex of [SPORTS_EVENT_REGEX, SPORTS_TEAM_REGEX, SPORTS_FRAMING_REGEX]) {
    for (const match of t.matchAll(regex)) signals.add(match[0].toLowerCase());
  }
  return signals.size >= 2;
}

/** Hyperbolic fight talk ("kill each other") in sports trash-talk, not canon deaths. */
function isColloquialInterpersonalViolence(text) {
  const t = String(text || "");
  return (
    (/\b(kill(?:ing|s|ed)?|murder(?:ing|s|ed)?|fight(?:ing|s)?)\b/i.test(t) &&
      /\b(each other|one another)\b/i.test(t)) ||
    (/\bfighting\b/i.test(t) && /\btrying to kill\b/i.test(t))
  );
}

/** MMO / gaming server chatter — not TV plot. */
function isGamingMmoContext(text) {
  const t = String(text || "").toLowerCase();
  return (
    /\b(world of warcraft|warcraft|wow|mmo|deepseek|bot[\s-]?based|gaming server)\b/.test(t) &&
    /\b(dungeon|level up|characters?|server|players?|bots?)\b/.test(t)
  );
}

/** Job-training anxiety ("worried about forgetting during training") — not plot. */
function isForgetfulTrainingContext(text) {
  const t = String(text || "");
  return (
    /\bforgetting\b/i.test(t) &&
    /\b(training|memorize|onboarding|learn|stuff during|new job|first job|retail)\b/i.test(t)
  );
}

/** Retail / first-job advice threads — unrelated to shielded titles. */
function isCareerAdviceContext(text) {
  const t = String(text || "").toLowerCase();
  const hits = [
    /\b(first job|first retail|retail job|got hired|new job|job ever|any advice)\b/.test(t),
    /\b(training|memorize|coworker|manager|shift|onboarding|notebook)\b/.test(t),
    /\br\/askretail\b/.test(t),
  ].filter(Boolean).length;
  return hits >= 2;
}

function canHardAllowCareerAdvice(text, protectedShows) {
  const t = String(text || "");
  if (!isCareerAdviceContext(t)) return false;
  if (protectedShowTitleInText(t, protectedShows)) return false;
  if (hasPlotRevealCue(t)) return false;
  if (hasFutureAppearanceInText(t)) return false;
  return true;
}

/** Official trailer / format promo without plot beats. */
function canHardAllowPromoTrailer(text, protectedShows) {
  const t = String(text || "");
  const isTrailerPromo =
    /\bofficial\s+(?:screen\s*x\s+)?trailer\b/i.test(t) ||
    /\b(?:screen\s*x|screenx|imax|dolby(?: cinema| atmos)?)\s+trailer\b/i.test(t) ||
    (/\b(?:teaser|trailer)\b/i.test(t) &&
      /\b(?:official|premiere|drops?|debut|in theaters|coming soon)\b/i.test(t) &&
      !/\b(dies|killed|death of|twist|ending|finale|reveals? that)\b/i.test(t));
  if (!isTrailerPromo) return false;
  if (!protectedShowTitleInText(t, protectedShows)) return false;
  if (hasPlotRevealCue(t)) return false;
  if (hasFutureAppearanceInText(t)) return false;
  if (/\b(first look|footage from|side[\s-]by[\s-]side|vs\.?|versus|apparently)\b/i.test(t)) return false;
  return true;
}

function hasStrongTier1Anchor(tier1ByShow, matchedShows) {
  return matchedShows.some((showName) => {
    const terms = tier1ByShow?.[showName]?.matchedTerms || [];
    return terms.some((term) => {
      const t = String(term || "").trim();
      return t.includes(" ") && t.length >= 8;
    });
  });
}

function canHardAllowGamingMmoPost(text, protectedShows) {
  const t = String(text || "");
  if (!isGamingMmoContext(t)) return false;
  if (protectedShowTitleInText(t, protectedShows)) return false;
  return !hasPlotRevealCue(t);
}

function canHardAllowSportsCommentary(text, deathNameHitCount = 0) {
  if (!isSportsCommentaryContext(text)) return false;
  if (hasPlotRevealCue(text)) return false;
  if (
    deathNameHitCount > 0 &&
    /\b(dies|death of|killed off)\b/i.test(text) &&
    !isColloquialInterpersonalViolence(text)
  ) {
    return false;
  }
  return true;
}

/** "Forget about the dad's idea" — not plot forgetting / memory beats. */
function isForgetAboutColloquialContext(text) {
  return /\bforget about\b/i.test(String(text || ""));
}

/** Studio rights / Sony-Spidey contract chatter — industry meta, not Born Again plot. */
function isFranchiseBusinessMetaContext(text) {
  const t = String(text || "").toLowerCase();
  if (/\b(contract with sony|spidey contract|sony deal|studio deal|licensing deal|distribution deal)\b/.test(t)) {
    return true;
  }
  if (/\b(mcu|marvel|sony|disney)\b/.test(t) && /\b(contract|deal|rights|written into)\b/.test(t)) {
    return true;
  }
  if (
    /\bcharacters?\b/.test(t) &&
    /\bappear in the movies\b/.test(t) &&
    /\b(contract|sony|mcu|marvel|made that up)\b/.test(t)
  ) {
    return true;
  }
  return false;
}

/** "as it turns out" in casual speech — not a plot twist. */
function isColloquialTurnsOutContext(text) {
  const t = String(text || "");
  if (/\bas it turns out\b/i.test(t)) return true;
  if (/\bturns out (?:it|i|we|they|the|that|this|you|he|she)\b/i.test(t)) return true;
  if (/\bturns out[,]?\s+(?:very|pretty|not|hard|easy|simple|true|false|wrong|right|i)\b/i.test(t)) return true;
  return false;
}

/** "dead simple" etc. — not character death. */
function isDeadColloquialContext(text) {
  return /\bdead (?:simple|easy|wrong|right|serious|quiet|last|center|middle|end|on|set|beat|tired|broke|pan|honest|straight|calm)\b/i.test(
    String(text || "")
  );
}

/** "return the robe / return it within an hour" — not narrative "character returns". */
function isMerchandiseReturnContext(text) {
  return /\breturn(?:s|ing)?\s+(?:it|the|them|your|her|his|their|my)\b/i.test(String(text || ""));
}

/** Tabloid / relationship drama ("podcast to EXPOSE him for…") — not plot "expose the twist". */
function isCelebrityExposeTabloidContext(text) {
  const t = String(text || "").toLowerCase();
  if (/\bexpose\s+(?:him|her|them)\s+for\s+(?:being|cheating|having|lying|stealing)\b/.test(t)) return true;
  if (/\b(podcast|tiktok|instagram)\b/.test(t) && /\bexpose\s+(?:him|her|them)\b/.test(t)) return true;
  if (/\bwent on (?:a\s+)?podcast\b/.test(t) && /\bexpose\b/.test(t)) return true;
  return false;
}

function hasMajorSpoilerCue(text) {
  const t = stripFigurativeKillIt(text);
  if (isSportsCommentaryContext(t)) return false;
  if (isGamingMmoContext(t) && isColloquialInterpersonalViolence(t)) return false;
  if (isGamingMmoContext(t) && /\bfight(?:s|ing)?\b/i.test(t) && !/\b(dies|death of|killed off|murdered)\b/i.test(t)) {
    return false;
  }
  if (isNonViolentShotContext(t)) return false;
  if (!SIGNAL_PATTERNS.majorSpoilerCues.test(t)) return false;
  if (isForgetAboutColloquialContext(t)) return false;
  if (isMerchandiseReturnContext(t) || isCelebrityExposeTabloidContext(t)) return false;
  if (isColloquialTurnsOutContext(t) || isDeadColloquialContext(t) || isForgetfulTrainingContext(t)) return false;
  if (isColloquialInterpersonalViolence(t)) return false;

  // Bare "reveals/revealed/revealing" is too broad in social/news context and
  // caused hard-block false positives (e.g. finance/sports posts).
  // Require nearby plot-shaped anchors when reveal language is present.
  if (/\breveal(?:s|ed|ing)?\b/i.test(t)) {
    const hasPlotRevealAnchor =
      /\b(identity|secret identity|twist|ending|finale|dies|death|killed|murdered|betray(?:ed|al)|turns out|was behind|is actually|was actually|origin story|villain|mother|father|brother|sister|wife|husband)\b/i
        .test(t);
    if (!hasPlotRevealAnchor) return false;
  }

  return true;
}

function hasDeathCueForSignals(text) {
  const t = stripFigurativeKillIt(text);
  if (!DEATH_CUE_REGEX.test(t)) return false;
  if (isFigurativeKilledContext(t)) return false;
  if (isNonViolentShotContext(t)) return false;
  if (isColloquialInterpersonalViolence(t)) return false;
  if (isSportsCommentaryContext(t) && /\b(kill|murder|death|die|fighting)\b/i.test(t)) return false;
  return true;
}

function hasOriginRevealCue(text) {
  return SIGNAL_PATTERNS.originRevealCue.test(String(text || ""));
}

/** Review/schedule/credits copy — skip LLM unless plot-shaped overrides are present. */
function canHardAllowReviewMeta(text, deathNameHitCount = 0) {
  const t = String(text || "");
  const hasReviewMeta =
    SIGNAL_PATTERNS.reviewMetaDiscussion.test(t) ||
    (SIGNAL_PATTERNS.nonSpoilerContext.test(t) &&
      /\b(directed by|written by|created by|airs?(?:\s+on|\s+every)?|finale review|episode review)\b/i.test(t));

  if (!hasReviewMeta) return false;
  if (hasPlotRevealCue(t)) return false;
  if (hasDeathCueForSignals(t) && deathNameHitCount > 0) return false;
  if (hasDeathCueForSignals(t) && /\b(dies|killed|murdered|death of|killed off)\b/i.test(t)) return false;
  if (hasMajorSpoilerCue(t) && !/\b(review|reviews|recap|directed by|written by|airs?|reception|premiere)\b/i.test(t)) {
    return false;
  }
  return true;
}

const HIGH_RISK_SECTION_REGEX = /\b(premise|plot|synopsis|story|characters?)\b/i;
const LOW_RISK_SECTION_REGEX = /\b(casting|production|reception|reviews?|music|soundtrack|broadcast|distribution|development|accolades?|home media|filming|notes|release|renewal|ratings)\b/i;
/**
 * Ordinary words that are also part of a character's or actor's name ("Will Byers", "Security Guard").
 * They count as a name only when capitalised. From the casts of 480 popular titles.
 */
const ORDINARY_NAME_WORDS = new Set(
  (
    "accident acting action actor additional address addressed adult affairs after agency agent aircraft airline " +
    "airplane airport akin alpha also amateur ancient angry animal announcement another archive archived area arms " +
    "army arrow artist assembly assistant attack attacker auction audience auto automated away baby background bags " +
    "band bank battle bear before behind being best beta bike bill bills black blind block blood blue body bomb book " +
    "boot boss brain brand bridge bridges bright broad broken bubble buddy building buried burning business button " +
    "call camera campaign captures carbon card care carrier case cash causes cell center chain chair chance channel " +
    "character charge charitable charity chat check child children chips choose church circle citizens city civil " +
    "civilian claiming class clear client clock clone cloud code coffee coins college comment commercial commission " +
    "communications companion company competition computer construction contact control controller convenience cool " +
    "cope core corner cotton council count counter country countryside couple course courses court crash crazy " +
    "creative crew crime cross crowd customer daily dance dark data date dead death debt deep defence defense " +
    "delivery department design designer desire desk detective director division doctor doom door double dozen draw " +
    "dream drink driver driving drug dude during dying early earth eating edge editor editorial education emergency " +
    "employee engineer engineering escape estate ethical even evil execution executive expert extra extract eyes face " +
    "factory fair faith falls family fancy fantasy farm farmer farmers farming father feed field fields fight " +
    "fighting film final finance fine fire first fish five flight flip floor food foot force foreign former four " +
    "free freedom fresh friend friendly from front fuel full fund funny future gains gambling game garage garden gate " +
    "gear general getting ghost giant glass going gold golf good government grade grandmother grant great greed green " +
    "grey grocery gross group guide guns hack haha hand hands handy hang happy hardware head headed hearing heart " +
    "hell high hill himself hire history hold hole holiday home homeless hood hope hospital host hours house huge " +
    "human hundred hungry hurt identity idiot important insane inspired insurance interesting international " +
    "interpreter interviewer investigation investor irrational island joking judge jump junior keyboard keys kids " +
    "killed killer labs lady land lane language last later lawyer lazy lead leader leading leaving left legal lesser " +
    "letter library light line list listening little live living loan local lock long looking loose lost loud love " +
    "luck lucky lunch machine magic mail main maintenance major making manager mark market master masters match math " +
    "mean medical member mental merit meter middle might miles military milk mine mini minor mins miss missing " +
    "mission model moment monster month months moon more morning mother mountain mouse movie moving murder muscle " +
    "music name nation national native near network newly news next nice night nobody note number office official " +
    "older oldest only open opening operator ordinary organization other outside overall owner pace page pain parent " +
    "park parking part partisan party passenger passing past patch patient pedestrian peer people person phone " +
    "physics picking pickup pilot plain plane planning plant plastic play player playing plot pocket podcast police " +
    "political pool pops porn post potential power president press pretty preview price pride primary prime prison " +
    "private production program proud public publishing quick race radio random read reader reading real really " +
    "record refuse relative remaining rental report resident resistance restaurant return rich right robot rock " +
    "rocket rocks role roll room root rush safety said sake sales sane scary scene school science screen screw second " +
    "secondary secret section security self sell sellers semi senior sense sent sequence server service sessions " +
    "settle shift ship shocked shop short shorter shot show sign signing silly single sister skin skip slave sleeping " +
    "slice slow small smoking social society solid solution song soon soul sound southern space speaker speech spirit " +
    "sport spot stable stacks staff stage stand state statement station stealing steel steps stick stop store strange " +
    "strategy street strike strong student stupid sudo suit summer super supermarket supply sweet switch table take " +
    "takes talking target taxi teach teacher team teammate tech teen teenager teeth terminal that thin thing third " +
    "threads three through ticket time tiny together tone tough tour town track traffic train travel treat tree " +
    "trigger trip trouble truck true truth twice type uncanny under union unit universe university unknown various " +
    "vendor versions victim video viral virtue vision voice voices waiting walking wall walls wants waste watch " +
    "watching water weak wealthy weapons weather weeks well western white whose wife wild will wind wing wisdom wise " +
    "with woman women wonder worker working world writer year years young younger zero"
  ).split(" ")
);

/** Capitalised words that are not a name on their own, though a cast list can hold them ("One", "Aunt May"). */
const NOT_SHORT_NAMES = new Set(
  (
    "a ace act add age ago ah air all am an and any are arm art as ask at ate bad bag bar bat bay be bed bee bet bid big bit " +
    "box boy bus but buy by bye can car cat ceo col cop cow cry cut dad day did die dig do doc dog dr dry due ear eat egg ego " +
    "eh end era etc eye fan far fat few fit fix fly for fox fun fur gas get go god got gun guy had has hat he her hey hi him " +
    "his hit hot how i ice if ii iii ill in inc is it its iv jet job joy jr key kid kit lab law lay led leg let lie lot low lt " +
    "ma mad man map may me men met mix mob mom mr mrs ms mud mum my net new no nor not now nun nut odd of off oh oil ok old on " +
    "one or our out own pa pan pay pen per pet pop pro put ran rat raw red rid rip rob row run sad sat saw say sea see ser set " +
    "she sir sit six sky so son spy sr sue sun tax tea ten the tie to toe too top toy try tv two uk up us use van vs war was " +
    "way we wet who why win wit won wow yes yet you zoo"
  ).split(" ")
);

const TIER1_TOKEN_BLOCKLIST = new Set([
  "the",
  "and",
  "show",
  "series",
  "season",
  "episode",
  "finale",
  "kitchen",
  "city",
  "story",
  "character",
  "characters",
  "revealed",
  // Honorifics / family words from split names (e.g. "Father Lantom" → false "my father" hits).
  "father",
  "mother",
  "sister",
  "brother",
  "uncle",
  "aunt",
  "cousin",
  "daughter",
  "husband",
  "wife",
  "parent",
  "child",
  "friend",
  "lover",
  "enemy",
  // Common split tokens from superhero / genre names.
  "doctor",
  "captain",
  "general",
  "sergeant",
  "agent",
  "nurse",
  "professor",
  "master",
  "priest",
  "saint",
  "king",
  "queen",
  "prince",
  "princess",
  "lord",
  "lady",
  "black",
  "white",
  "scarlet",
  "golden",
  "silver",
  "young",
  "little",
  "great",
  "dark",
  "light",
  "holy",
  "devil",
  "iron",
  "steel",
  "ghost",
]);

/** Rumors, leaks, official promo, footage analysis, or rumored plot beats in unreleased media. */
function hasFutureAppearanceInText(text) {
  const t = String(text || "");
  if (isFranchiseBusinessMetaContext(t)) return false;
  if (/\b(will|may|might|could|set to|expected to)\s+appear\b/i.test(t)) return true;
  if (
    /\b(first look|new look|official look|sneak peek|debut look|get (?:your )?first look|check out (?:the )?first look)\s+at\b/i.test(
      t
    )
  ) {
    return true;
  }
  if (/\b(teaser|poster|still|promo|trailer|footage)\s+(?:shows?|features?|reveals?|debuts?)\b/i.test(t)) {
    return true;
  }
  if (/\b(?:new|fresh|latest|leaked?|official|exclusive)\s+footage\b/i.test(t)) return true;
  if (/\bfootage from\b/i.test(t)) return true;
  if (/\bside[\s-]by[\s-]side comparison\b/i.test(t)) return true;
  if (
    /\b(?:looks?|looked|appearing)\s+(?:significantly|noticeably|much|very|considerably|different|bigger|smaller|taller|older|younger|updated)\b/i.test(
      t
    ) &&
    /\bin\b/i.test(t)
  ) {
    return true;
  }
  if (/\bvisual analysis\b/i.test(t) && /\b(?:footage|stills?|frame|scene|comparison|scaled up|film)\b/i.test(t)) {
    return true;
  }
  if (/\bscaled up\b/i.test(t) && /\b(?:for this film|for the film|in the film|for this movie|for the movie)\b/i.test(t)) {
    return true;
  }
  if (
    /\b(apparently|supposedly|reportedly|rumou?red to|we'?ll have|we will have|looks like we'?ll)\b/i.test(t) &&
    (/\bvs\.?\b|\bversus\b/i.test(t) ||
      /\b(?:we'?ll have|we will have|features?|includes?|introduces?)\b/i.test(t))
  ) {
    return true;
  }
  return /\bappear(?:s|ing)?\s+in\b/i.test(t) && SIGNAL_PATTERNS.speculativeLeak.test(t);
}

/** Coding, journaling apps, career posts — unrelated to shielded titles. */
function isUnrelatedPersonalContext(text) {
  const t = String(text || "").toLowerCase();
  const hits = [
    /\b(?:coding|programming|learn(?:ed|ing)? to code|taught myself to code|zero coding)\b/.test(t),
    /\b(?:kotlin|javascript|typescript|python|swift|react native|android app|ios app)\b/.test(t),
    /\bbuilt an? (?:app|android|ios)\b/.test(t),
    /\bjournaling app\b/.test(t),
    /\b(?:side project|portfolio project|pet project)\b/.test(t),
    /\bself[\s-]?improvement\b/.test(t),
  ].filter(Boolean).length;
  return hits >= 2;
}

function canHardAllowUnrelatedPersonalPost(text, protectedShows) {
  const t = String(text || "");
  if (!isUnrelatedPersonalContext(t)) return false;
  if (protectedShowTitleInText(t, protectedShows)) return false;
  if (hasPlotRevealCue(t)) return false;
  if (hasFutureAppearanceInText(t)) return false;
  if (/\b(spoilers?|killed off|dies|death of|plot twist|season finale)\b/i.test(t)) return false;
  return true;
}

function protectedShowTitleInText(text, protectedShows) {
  const normalizedText = normalizeForMatch(text);
  if (!normalizedText) return false;
  return protectedShows.some((showName) => {
    const phrase = normalizeForMatch(showName);
    if (!phrase || phrase.length < 8) return false;
    return normalizedText.includes(phrase);
  });
}

function looksLikeShowPage(pageUrl, showName) {
  const normalizedUrl = normalizeForMatch(pageUrl);
  const normalizedShow = normalizeForMatch(showName);
  if (!normalizedUrl || !normalizedShow) return false;
  return normalizedShow
    .split(" ")
    .filter((token) => token.length >= 4)
    .every((token) => normalizedUrl.includes(token));
}

// "X is killed by Y" / "X dies" — the victim is everything before the first of these.
const DEATH_SUBJECT_END_REGEX =
  /\s+(?:is|was|are|were|gets|got|dies|died|sacrifices|sacrificed|commits|committed|succumbs|succumbed|falls|fell|perishes|perished|drowns|drowned|bleeds|bled|has|had)\b/i;
// "Y kills X in the church" — the victim follows the verb.
const ACTIVE_KILL_VERB_REGEX =
  /\s+(?:kills|killed|murders|murdered|executes|executed|shoots|shot|stabs|stabbed|beheads|beheaded|poisons|poisoned|strangles|strangled|assassinates|assassinated|slays|slew)\s+/i;
const DEATH_OBJECT_END_REGEX = /[,.;]|\s+(?:in|on|at|with|by|after|during|inside|outside|while|to|before|as)\b/i;

/** Victim name(s) from one `character_deaths` sentence; empty when the shape is unclear. */
function extractDeathVictimNames(sentence) {
  const s = String(sentence || "").trim();
  const passive = DEATH_SUBJECT_END_REGEX.exec(s);
  const active = ACTIVE_KILL_VERB_REGEX.exec(s);

  let segment = "";
  if (active && (!passive || active.index < passive.index)) {
    segment = s.slice(active.index + active[0].length).split(DEATH_OBJECT_END_REGEX)[0];
  } else if (passive) {
    segment = s.slice(0, passive.index);
  }

  return segment
    .split(/\s*(?:[,&()]|\band\b)\s*/i)
    .map((part) => part.replace(/["“”]/g, "").replace(/^the\s+/i, "").trim())
    .filter((part) => {
      // Names only: skip lowercase fragments and vague subjects like "A major character".
      if (!/^[A-Z]/.test(part) || /^(?:an?|another|one|someone|several|many|most|all|both)\s/i.test(part)) {
        return false;
      }
      const words = normalizeForMatch(part).split(" ");
      if (words.length > 5) return false;
      // A lone short or generic word ("Ray", "Father") matches far too much unrelated text.
      return words.length > 1 || (words[0].length >= 5 && !TIER1_TOKEN_BLOCKLIST.has(words[0]));
    });
}

/**
 * Characters who die, as one list of normalized aliases per victim.
 * Derived from the story graph's `character_deaths` sentences, so shows added
 * before this existed work without being re-added.
 */
function getDeathVictims(showContext) {
  if (!showContext || typeof showContext !== "object") return [];
  const padded = (value) => ` ${value} `;
  const knownNames = normalizeList([
    ...normalizeList(showContext.key_characters),
    ...normalizeList(showContext.tmdb_character_names),
  ])
    .map(normalizeForMatch)
    .filter((name) => name.includes(" "));

  const victims = normalizeList(showContext.character_deaths)
    .flatMap(extractDeathVictimNames)
    .map((name) => {
      const victim = normalizeForMatch(name);
      // "Father Paul Lantom" in the graph should also hit on the cast list's "Paul Lantom".
      const aliases = knownNames.filter(
        (known) => padded(victim).includes(padded(known)) || padded(known).includes(padded(victim))
      );
      return [...new Set([victim, ...aliases])];
    });

  // Older stored graphs may carry an explicit list.
  const legacy = normalizeList(showContext.major_death_names).map((name) => [normalizeForMatch(name)]);
  return [...victims, ...legacy].filter((aliases) => aliases[0]);
}

/** Every verb and noun hasExplicitNamedDeath looks for; lets posts without one skip the victim lookup. */
const EXPLICIT_DEATH_WORD_REGEX =
  /\b(?:executed|executes|execution|killed|kills|murdered|murders|murder|slain|assassinated|assassinates|assassination|beheaded|dies|died|death)\b/i;
const EXPLICIT_DEATH_HEDGE_REGEX = /\b(?:not|never|almost|nearly|isn|wasn|doesn|didn|if|whether|maybe|might|could)\b/;

/** A sentence end or line break, but not the dot in "Dr. Manhattan", "J. Jonah Jameson" or "e.g. this". */
const SENTENCE_BREAK_REGEX =
  /(?<=[.!?])(?<!\b(?:dr|mrs?|ms|prof|sgt|lt|capt|col|gen|rev|st|jr|sr|vs|[a-z])\.)\s+|\n+/i;

/**
 * A known victim stated to die in so many words ("Ray Nadeem is executed",
 * "the death of Ben Urich"). Unambiguous, so it can hard-block without the LLM.
 * Looser death wording ("kills it", "shot", a death word elsewhere in the post)
 * is left to the semantic judge.
 */
function hasExplicitNamedDeath(text, victims) {
  // One sentence at a time, so "I could not believe it. Ned Stark is executed" is not read as hedged.
  return String(text || "")
    .split(SENTENCE_BREAK_REGEX)
    .some((sentence) => sentenceStatesNamedDeath(sentence, victims));
}

function sentenceStatesNamedDeath(sentence, victims) {
  const padded = ` ${normalizeForMatch(sentence)} `;
  return victims.some((aliases) =>
    aliases.some((name) => {
      if (!padded.includes(` ${name} `)) return false;
      // Aliases are already normalized to [a-z0-9_ ], so they are regex-safe.
      const patterns = [
        new RegExp(
          ` ${name} (?:\\w+ ){0,3}(?:is|was|gets|got|being|been) (?:\\w+ ){0,2}(?:executed|killed|murdered|slain|assassinated|beheaded) `
        ),
        new RegExp(` ${name} (?:\\w+ ){0,2}(?:dies|died) `),
        new RegExp(` (?:kills|killed|murders|murdered|executes|executed|assassinates|assassinated) ${name} `),
        new RegExp(` (?:death|murder|execution|assassination) of ${name} `),
        new RegExp(` ${name} s (?:death|murder|execution|assassination) `),
      ];
      return patterns.some((pattern) => {
        const match = pattern.exec(padded);
        if (!match) return false;
        // Include a few words of lead-in so "if Ray Nadeem dies" / "I doubt … is killed" stay with the LLM.
        const leadIn = padded.slice(Math.max(0, match.index - 30), match.index);
        return !EXPLICIT_DEATH_HEDGE_REGEX.test(leadIn + match[0]);
      });
    })
  );
}

function extractContextTerms(showContext) {
  if (!showContext || typeof showContext !== "object") return [];

  // LLM-generated key_characters covers all seasons; TMDB cast is a billing-order fallback.
  // Do NOT split character_deaths / event_facts / outcomes / relationships into
  // loose words for Tier 1. That surfaced generic English ("mother", "health",
  // "killed", "family") and matched unrelated Reddit posts, then the LLM blurred them.
  // Tier 1 stays anchored to explicit names: key_characters + TMDB (plus word splits of
  // those multi-word names in tier1AnalyzeShow) + the show title (matchTitle).
  return normalizeList([
    ...normalizeList(showContext.key_characters),
    ...normalizeList(showContext.tmdb_character_names),
    ...normalizeList(showContext.tmdb_actor_names),
  ]);
}

/** Words of a name distinctive enough to match on their own. */
function distinctiveTokens(name) {
  return name
    .split(/\s+/)
    .map((token) => token.replace(/[^\w']/g, "").replace(/(?:'s|’s)$/i, ""))
    .filter((token) => token.length >= 4 && !TIER1_TOKEN_BLOCKLIST.has(token));
}

/**
 * Whether the text names this title. Titles match as whole phrases, never word by word:
 * "last" is not "The Last of Us". People also shorten titles, so a few short forms count too.
 * `terms` is evidence for a hard-block, so only the title as written adds any. Short forms can be
 * everyday phrases ("brand new day"): they only bring the text to the LLM.
 */
function matchTitle(text, showName) {
  const plain = (value) => String(value || "").toLowerCase().replace(/’/g, "'").normalize("NFD").replace(/\p{M}/gu, "");
  const spaced = (value) => ` ${normalizeForMatch(value.replace(/&/g, " and "))} `;
  // "Spider-Man", "Grey's" and "S.H.I.E.L.D." are also written "Spiderman", "Greys" and "SHIELD".
  const joined = (value) => spaced(value.replace(/[-'.*·;]/g, ""));
  const title = plain(showName).trim();
  const spacedText = spaced(plain(text));
  // The second copy drops possessives, for "Greys Anatomy's finale".
  const joinedText = joined(plain(text)) + joined(plain(text).replace(/'s\b/g, ""));
  // A lone short or generic word ("It", "Show") says nothing about the title.
  const isUsable = (phrase) =>
    phrase.trim().includes(" ") || (phrase.trim().length >= 4 && !TIER1_TOKEN_BLOCKLIST.has(phrase.trim()));
  const isNamed = (phrase) =>
    (isUsable(spaced(phrase)) && spacedText.includes(spaced(phrase))) ||
    (isUsable(joined(phrase)) && joinedText.includes(joined(phrase)));

  if (title && spacedText.includes(spaced(title)) && isUsable(spaced(title))) {
    return { isMentioned: true, terms: [title] };
  }

  const withoutSequel = (value) => value.replace(/\s+(?:part\s+\w+|(?:vol(?:ume|\.)?\s+)?\d+|i{2,3}|iv|vi{0,3}|ix|x)$/, "");
  // "Last of Us" and "Mandalorian" are clear without "The"; "bear" and "boys" are not.
  const withoutThe = (value) => value.replace(/^the\s+(?=\S+\s|\S{7})/, "");
  const [main, ...subtitles] = wikiShortName(title).split(/:\s+|\s+[-–—]\s+/);
  const clearSubtitles = subtitles
    .filter((part) => !/^(?:part|chapter|episode|season|volume|vol\.?|book)\s+\S+$/.test(part))
    .map(withoutSequel)
    // Short ones such as "For Good" are everyday phrases.
    .filter((part) => !part.includes(" ") || part.length >= 10);
  const shortForms = [wikiShortName(title), withoutSequel(main), ...clearSubtitles].map(withoutThe);
  return { isMentioned: [title, ...shortForms].some(isNamed), terms: [] };
}

/**
 * Whether the text uses a short name ("Jon") or a nickname ("Gus") of a character.
 * Many people share these, so they only bring the text to the LLM and are never evidence for a block.
 */
function mentionsShortName(text, showContext) {
  const names = normalizeList([
    ...normalizeList(showContext?.key_characters),
    ...normalizeList(showContext?.tmdb_character_names),
  ]);
  const words = names.flatMap((name) => name.split(/\s+/)).map((word) => word.replace(/[^\p{L}'-]/gu, ""));
  const nicknames = normalizeList(showContext?.nicknames);
  const candidates = [...words.filter((word) => word.length === 3), ...nicknames].filter(
    (name) => /^\p{Lu}/u.test(name) && !NOT_SHORT_NAMES.has(name.toLowerCase())
  );
  const known = new Set([...words, ...nicknames.flatMap((name) => name.split(/\s+/))].map((word) => word.toLowerCase()));
  // In "Every Word Capitalised" text a capital after the name says nothing.
  const allWords = text.match(/\p{L}[\p{L}'’-]*/gu) || [];
  const isTitleCase = allWords.filter((word) => /^\p{Lu}/u.test(word)).length > allWords.length * 0.6;
  const isShouting = allWords.filter((word) => word.length > 1 && word === word.toUpperCase()).length > allWords.length * 0.6;

  return [...new Set(candidates)].some((name) => {
    const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/^The /, "[Tt]he ");
    const written = isShouting ? `(?:${escape(name)}|${escape(name.toUpperCase())})` : escape(name);
    // The next word on the same line, which may be a surname.
    const mentions = text.matchAll(
      new RegExp(`(?<![\\p{L}\\p{N}_-])${written}(?![\\p{L}\\p{N}_-])(?:[^\\S\\r\\n]+(\\p{Lu}[\\p{L}'’-]+))?`, "gu")
    );
    return [...mentions].some((mention) => {
      if (/\b(?:HBO|Pro)\s+$/.test(text.slice(0, mention.index))) return false;
      // "Tom Brady" is somebody else, "Tom DIED" is not.
      if (mention[1] && mention[1] === mention[1].toUpperCase()) return true;
      const next = (mention[1] || "").replace(/^I['’].*|['’]s$/, "").toLowerCase();
      return !next || isTitleCase || known.has(next) || NOT_SHORT_NAMES.has(next);
    });
  });
}

function tier1AnalyzeShow(textToAnalyze, showContext, showName = "") {
  const normalizedText = normalizeForMatch(textToAnalyze);
  const entities = extractContextTerms(showContext);
  const { isMentioned, terms: matchedTerms } = matchTitle(textToAnalyze, showName);

  entities.forEach((entity) => {
    const full = String(entity || "").toLowerCase().trim();
    if (!full) return;

    const normalizedPhrase = normalizeForMatch(full);
    if (normalizedPhrase.includes(" ") && normalizedPhrase.length >= 8 && normalizedText.includes(normalizedPhrase)) {
      matchedTerms.push(full);
    }

    distinctiveTokens(full).forEach((token) => {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regex = new RegExp(`(^|\\W)${escaped}(?:['’]s)?(?=$|\\W)`, "i");
      if (!regex.test(normalizedText)) return;
      const capitalised = new RegExp(`\\b(?:${token[0].toUpperCase()}${token.slice(1)}|${token.toUpperCase()})\\b`);
      if (ORDINARY_NAME_WORDS.has(token) && !capitalised.test(textToAnalyze)) return;
      matchedTerms.push(token);
    });
  });

  if (matchedTerms.length) {
    debugLog(`${LOG_PREFIX} Tier1 matched terms`, {
      sample: matchedTerms.slice(0, 5),
      total: matchedTerms.length,
    });
  }

  return {
    isMatch: isMentioned || matchedTerms.length > 0 || mentionsShortName(textToAnalyze, showContext),
    matchedTerms,
    matchedCount: matchedTerms.length,
  };
}

function getSectionRiskAdjustment(sectionHint = "") {
  const section = String(sectionHint || "").trim();
  if (!section) return 0;
  if (HIGH_RISK_SECTION_REGEX.test(section)) return 0.15;
  if (LOW_RISK_SECTION_REGEX.test(section)) return -0.18;
  return 0;
}

function makeDeterministicHardAllow(reason, riskScore, cap = -0.65) {
  return {
    hardBlock: { matched: false, reason: "" },
    hardAllow: { matched: true, reason },
    riskScore: Math.min(riskScore, cap),
  };
}

function makeDeterministicHardBlock(reason, riskScore, floor = 0.75) {
  return {
    hardBlock: { matched: true, reason },
    hardAllow: { matched: false, reason: "" },
    riskScore: Math.max(riskScore, floor),
  };
}

/** Hard-allow obvious non-fiction: README safety lines, product growth posts, etc. */
function isDeterministicNonFictionSnippet(text) {
  const t = String(text || "").trim().toLowerCase();
  if (!t) return false;
  if (/\bdo not commit (?:real )?api keys?\b/.test(t)) return true;
  if (/\bavoid sharing screenshots that expose credentials\b/.test(t)) return true;
  if (/\bnever (?:commit|push)\b.*\b(api keys?|secrets?|tokens?)\b/.test(t)) return true;
  const growthHits = [
    /\b\d[\d,]{2,}\+?\s*users\b/.test(t),
    /\b(word of mouth|no ads\.?\s*no social media|linkedin posts?)\b/.test(t),
    /\b(req\/day|req\/week)\b/.test(t) && /\b(claude|kimi|gpt)\b/.test(t),
    /\bfree tier\b/.test(t) && /\b(cut(?:ting)? costs|feedback)\b/.test(t),
    /\bplease let me know what you think in the comments\b/.test(t),
    /\bget your free\b/.test(t) && /\b(resume review|trial|account)\b/.test(t),
    /\b(sign up|signups?)\b/.test(t) && /\b(feedback|waitlist|product)\b/.test(t),
  ].filter(Boolean).length;
  return growthHits >= 2;
}

function computeDeterministicSignals({
  text,
  fullText = "",
  pageUrl,
  sectionHint,
  matchedShows,
  protectedShows = matchedShows,
  tier1ByShow,
  showContexts,
}) {
  const strongestTier1MatchCount = matchedShows.reduce((maxCount, showName) => {
    const count = tier1ByShow[showName]?.matchedCount || 0;
    return Math.max(maxCount, count);
  }, 0);
  const isLikelyShowPage = matchedShows.some((showName) => looksLikeShowPage(pageUrl, showName));
  const paddedText = ` ${normalizeForMatch(text)} `;
  const deathVictims = matchedShows.flatMap((showName) => getDeathVictims(showContexts?.[showName]));
  const deathNameHitCount = deathVictims.filter((aliases) =>
    aliases.some((alias) => paddedText.includes(` ${alias} `))
  ).length;
  const reviewMetaHardAllow = canHardAllowReviewMeta(text, deathNameHitCount);
  const sportsHardAllow = canHardAllowSportsCommentary(text, deathNameHitCount);
  const suppressPlotCues = reviewMetaHardAllow || sportsHardAllow;
  const hasMajorCue = suppressPlotCues ? false : hasMajorSpoilerCue(text);
  const hasOriginReveal = suppressPlotCues ? false : hasOriginRevealCue(text);
  const hasRelationshipReveal = SIGNAL_PATTERNS.relationshipReveal.test(text);
  const hasTwistIdentity = SIGNAL_PATTERNS.twistIdentity.test(text);
  const hasDeathCue = hasDeathCueForSignals(text);
  const looksLikeNonSpoilerContext = SIGNAL_PATTERNS.nonSpoilerContext.test(text);
  const looksLikeCastingAnnouncement = SIGNAL_PATTERNS.castingAnnouncement.test(text);
  // Speculative/leak language overrides casting and production hard-allows —
  // "spotted on set, seemingly returning as X" reveals character presences and must go to LLM.
  const isSpeculativeLeak = SIGNAL_PATTERNS.speculativeLeak.test(text);
  // A character who dies, named next to death wording, is a spoiler even inside
  // review / casting / Reception copy — let the LLM judge it instead of waving it through.
  const hasNamedDeath = hasDeathCue && deathNameHitCount > 0;
  const blocksContextHardAllow = hasRelationshipReveal || hasTwistIdentity || isSpeculativeLeak || hasNamedDeath;
  const sectionRisk = getSectionRiskAdjustment(sectionHint);

  // Generic tier1 matches should contribute modestly by default.
  let riskScore = sectionRisk + Math.min(0.22, strongestTier1MatchCount * 0.05);

  if (hasMajorCue) riskScore += 0.25;
  if (hasOriginReveal) riskScore += 0.22;
  if (hasTwistIdentity) riskScore += 0.2;
  if (hasRelationshipReveal) riskScore += 0.35;
  // Death names are high-signal only when explicit death/fate language appears.
  if (hasDeathCue && deathNameHitCount > 0) {
    riskScore += Math.min(0.3, deathNameHitCount * 0.1);
  } else if (deathNameHitCount > 0) {
    riskScore -= Math.min(0.15, deathNameHitCount * 0.05);
  }
  if (looksLikeNonSpoilerContext) riskScore -= 0.2;
  if (looksLikeCastingAnnouncement) riskScore -= 0.2;

  const titleAnchoredForHardBlock =
    protectedShowTitleInText(text, matchedShows) ||
    protectedShowTitleInText(fullText, matchedShows) ||
    hasStrongTier1Anchor(tier1ByShow, matchedShows) ||
    deathNameHitCount > 0;

  if (canHardAllowBoxOfficeDiscussion(text) || canHardAllowBoxOfficeDiscussion(fullText)) {
    return makeDeterministicHardAllow("deterministic-box-office", riskScore);
  }

  if (
    hasRelationshipReveal &&
    strongestTier1MatchCount >= 1 &&
    titleAnchoredForHardBlock &&
    !isBoxOfficeDiscussionContext(text) &&
    !isBoxOfficeDiscussionContext(fullText)
  ) {
    return makeDeterministicHardBlock("deterministic-relationship-reveal", riskScore, 0.85);
  }

  if (reviewMetaHardAllow) {
    return makeDeterministicHardAllow("deterministic-review-meta", riskScore);
  }

  if (sportsHardAllow) {
    return makeDeterministicHardAllow("deterministic-sports-commentary", riskScore);
  }

  if (canHardAllowProductionExhibition(text)) {
    return makeDeterministicHardAllow("deterministic-production-exhibition", riskScore);
  }

  if (canHardAllowUnrelatedPersonalPost(text, protectedShows)) {
    return makeDeterministicHardAllow("deterministic-unrelated-personal", riskScore);
  }

  if (canHardAllowCareerAdvice(text, protectedShows)) {
    return makeDeterministicHardAllow("deterministic-career-advice", riskScore);
  }

  if (canHardAllowGamingMmoPost(text, protectedShows)) {
    return makeDeterministicHardAllow("deterministic-gaming-mmo", riskScore);
  }

  if (canHardAllowPromoTrailer(text, protectedShows)) {
    return makeDeterministicHardAllow("deterministic-promo-trailer", riskScore);
  }

  if (
    (hasMajorCue || hasTwistIdentity || hasOriginReveal) &&
    strongestTier1MatchCount >= 2 &&
    titleAnchoredForHardBlock &&
    !looksLikeCastingAnnouncement &&
    !looksLikeNonSpoilerContext
  ) {
    return makeDeterministicHardBlock("deterministic-major-cue", riskScore, 0.75);
  }

  if (hasOriginReveal && strongestTier1MatchCount >= 1 && !looksLikeCastingAnnouncement && !looksLikeNonSpoilerContext) {
    return makeDeterministicHardBlock("deterministic-origin-reveal-cue", riskScore, 0.72);
  }

  // *Silicon Valley*: LLMs often misread "rival repeatedly tries to acquire the startup"
  // as generic sitcom premise. It names characters + the MacGuffin company + an arc
  // spanning the series — treat as a spoiler when the user protects this title.
  const siliconValleyAcquisitionArc =
    /\bgavin\b/i.test(text) &&
    /\bpied\s+piper\b/i.test(text) &&
    /\b(acquires?|acquiring|acquisition|acquire)\b/i.test(text);
  if (
    siliconValleyAcquisitionArc &&
    matchedShows.some((showName) => normalizeForMatch(showName).includes("silicon valley"))
  ) {
    return makeDeterministicHardBlock("deterministic-silicon-valley-acquisition-arc", riskScore, 0.8);
  }

  if (isFranchiseBusinessMetaContext(text) || isFranchiseBusinessMetaContext(fullText)) {
    return makeDeterministicHardAllow("deterministic-franchise-business-meta", riskScore);
  }

  // Unreleased character/plot presence — rumors, leaks, promo, or footage analysis.
  const unreleasedMediaReveal = hasFutureAppearanceInText(text) || hasFutureAppearanceInText(fullText);
  const showTitleInScope =
    protectedShowTitleInText(text, matchedShows) || protectedShowTitleInText(fullText, matchedShows);
  if (unreleasedMediaReveal && showTitleInScope && !hasRelationshipReveal && !hasTwistIdentity) {
    return makeDeterministicHardBlock("deterministic-unreleased-character-reveal", riskScore, 0.82);
  }

  if (
    (isLikelyShowPage || SIGNAL_PATTERNS.reviewMetaDiscussion.test(text)) &&
    looksLikeNonSpoilerContext &&
    !blocksContextHardAllow
  ) {
    return makeDeterministicHardAllow("deterministic-nonspoiler-context", riskScore, -0.6);
  }

  // Casting/production context: must not be speculative/leak language.
  // "spotted on set, seemingly returning as X" goes to LLM, not hard-allowed.
  if (looksLikeCastingAnnouncement && !blocksContextHardAllow) {
    return makeDeterministicHardAllow("deterministic-casting-context", riskScore, -0.6);
  }

  // Section-level hard-allow: if the nearest heading is clearly non-plot
  // (Production, Broadcast, Reception, etc.) skip the LLM entirely.
  // A relationship reveal, identity twist, speculative leak, or named death can still override this.
  if (sectionHint && LOW_RISK_SECTION_REGEX.test(sectionHint) && !blocksContextHardAllow) {
    return makeDeterministicHardAllow("deterministic-low-risk-section", riskScore, -0.7);
  }

  return {
    hardBlock: { matched: false, reason: "" },
    hardAllow: { matched: false, reason: "" },
    riskScore: Math.max(-1, Math.min(1, riskScore)),
  };
}

function getDynamicThreshold(riskScore) {
  const dynamic = SPOILER_CONFIDENCE_THRESHOLD - riskScore * 0.2;
  return Math.max(MIN_CONFIDENCE_FLOOR, Math.min(0.9, dynamic));
}

function splitIntoSnippets(text) {
  return String(text || "")
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'])/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 60 || hasFutureAppearanceInText(part));
}

function pickBestEvaluationText(text, matchedShows, showContexts) {
  const snippets = splitIntoSnippets(text);
  if (!snippets.length) return text;

  let bestSnippet = text;
  let bestScore = -Infinity;

  snippets.forEach((snippet) => {
    const normalized = snippet.toLowerCase();
    const hasMajorCue = hasMajorSpoilerCue(normalized);
    const hasOriginReveal = hasOriginRevealCue(normalized);
    const hasRelationshipReveal = SIGNAL_PATTERNS.relationshipReveal.test(normalized);
    const hasTwistIdentity = SIGNAL_PATTERNS.twistIdentity.test(normalized);
    const hasFutureAppearance = hasFutureAppearanceInText(normalized);
    const looksNonSpoiler =
      SIGNAL_PATTERNS.nonSpoilerContext.test(normalized) ||
      SIGNAL_PATTERNS.castingAnnouncement.test(normalized) ||
      SIGNAL_PATTERNS.reviewMetaDiscussion.test(normalized) ||
      isSportsCommentaryContext(normalized) ||
      isExhibitionFormatProductionContext(normalized) ||
      isBoxOfficeDiscussionContext(normalized);

    let maxMatchCount = 0;
    matchedShows.forEach((showName) => {
      const analysis = tier1AnalyzeShow(snippet, showContexts[showName], showName);
      // A short form of the title is a match without counting as evidence.
      maxMatchCount = Math.max(maxMatchCount, analysis.matchedCount || Number(analysis.isMatch));
    });

    let score = maxMatchCount * 0.2;
    if (hasMajorCue) score += 0.5;
    if (hasOriginReveal) score += 0.4;
    if (hasTwistIdentity) score += 0.45;
    if (hasRelationshipReveal) score += 0.6;
    if (hasFutureAppearance) score += 0.55;
    if (looksNonSpoiler && !hasFutureAppearance) score -= 0.4;

    if (score > bestScore) {
      bestScore = score;
      bestSnippet = snippet;
    }
  });

  return bestSnippet;
}
