// 用于匹配 VTT/SRT 时间行（支持默认小时省略、多位数小时以及 1 到 3 位毫秒值）
export const VTT_SRT_TIME = /^(?:\d+:)?\d{2}:\d{2}[,.]\d{1,3} --> (?:\d+:)?\d{2}:\d{2}[,.]\d{1,3}/;
// LRC 格式的时间标记正则表达式
export const LRC_TIME_REGEX = /^\[\d{2}:\d{2}(\.\d{2,3})?\]/;
const LRC_METADATA_REGEX = /^\[(ar|ti|al|by|offset|re|ve):/i;

// 识别字幕文件的类型
export const detectSubtitleFormat = (lines: string[]): "ass" | "vtt" | "srt" | "lrc" | "error" => {
  // 获取前 50 行，并去除其中的空行
  const nonEmptyLines = lines.slice(0, 50).filter((line) => line.trim().length > 0);
  let assCount = 0,
    vttCount = 0,
    srtCount = 0,
    lrcCount = 0;

  for (let i = 0; i < nonEmptyLines.length; i++) {
    const trimmed = nonEmptyLines[i].trim();

    // ASS 格式判断：如果存在 [script info]，或对话行符合 ASS 格式
    if (/^\[script info\]/i.test(trimmed)) return "ass";

    // 如果第一行是 WEBVTT 标识，则为 VTT 格式
    if (i === 0 && /^WEBVTT($|\s)/i.test(trimmed)) return "vtt";

    if (/^dialogue:\s*\d+,[^,]*,[^,]*,/i.test(trimmed)) {
      assCount++;
    }
    // 匹配时间行
    if (VTT_SRT_TIME.test(trimmed)) {
      if (trimmed.includes(",")) {
        srtCount++;
      } else if (trimmed.includes(".")) {
        vttCount++;
      }
    }
    // 检测LRC格式的时间标记
    if (LRC_TIME_REGEX.test(trimmed)) {
      lrcCount++;
    }
    if (LRC_METADATA_REGEX.test(trimmed)) {
      lrcCount++;
    }
  }

  // 根据时间行分隔符数量判断
  if (assCount > 0 && assCount >= Math.max(vttCount, srtCount, lrcCount)) {
    return "ass";
  }
  if (lrcCount > 0 && lrcCount >= Math.max(vttCount, srtCount)) {
    return "lrc";
  }
  if (vttCount > srtCount) return "vtt";
  if (srtCount > 0) return "srt";
  return "error";
};

export const getOutputFileExtension = (fileType: string, bilingualSubtitle: boolean): string => {
  if (fileType === "lrc") {
    return "lrc";
  } else if (bilingualSubtitle || fileType === "ass") {
    return "ass";
  } else if (fileType === "vtt") {
    return "vtt";
  } else {
    return "srt";
  }
};

// 预编译正则表达式用于检测纯数字行
const INTEGER_REGEX = /^\d+$/;
// 检测当前行是否为整数和空行
const isValidSubtitleLine = (str: string): boolean => {
  const trimmedStr = str.trim();
  return trimmedStr !== "" && !INTEGER_REGEX.test(trimmedStr);
};

export const filterSubLines = (lines: string[], fileType: string) => {
  const contentLines: string[] = [];
  const contentIndices: number[] = [];
  const styleBlockLines: string[] = [];
  let startExtracting = false;
  let assContentStartIndex = 9;
  let formatFound = false;

  // Pre-compute VTT lines to skip (cue IDs + NOTE/STYLE/REGION blocks).
  // Teams meeting VTT puts a UUID-style cue ID immediately before each timecode
  // (e.g. "e33f7728-...../9-0"); without this skip those IDs leak into the LLM
  // input and the model translates or hallucinates them. Cue settings on the
  // timecode line itself (`align:start position:50%`) are already handled by
  // the prefix-only timecode regex.
  //
  // Cue ID detection requires the line to be the *first non-blank line in its
  // section* (i.e. preceded by a blank line). Without that guard, the last
  // content line of a cue would also be classified as a cue ID for the next
  // cue — a content line is followed by a blank then a timecode, which would
  // pass a naive look-ahead and silently drop subtitles.
  const VTT_TIMECODE_RE = /^[\d:.]+ --> [\d:.]+/;
  const vttSkipIndices = new Set<number>();
  if (fileType === "vtt") {
    let inMetaBlock = false;
    let prevWasBlank = true; // line 0 is treated as start-of-section
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (trimmed === "") {
        inMetaBlock = false;
        prevWasBlank = true;
        continue;
      }
      if (!inMetaBlock && /^(NOTE|STYLE|REGION)(\s|$)/.test(trimmed)) {
        inMetaBlock = true;
      }
      if (inMetaBlock) {
        vttSkipIndices.add(i);
        prevWasBlank = false;
        continue;
      }
      // Cue ID: first non-blank line in a section, not itself a timecode,
      // followed (after any blanks) by a timecode line.
      if (prevWasBlank && !VTT_TIMECODE_RE.test(trimmed)) {
        for (let j = i + 1; j < lines.length; j++) {
          const next = lines[j].trim();
          if (next === "") continue;
          if (VTT_TIMECODE_RE.test(next)) vttSkipIndices.add(i);
          break;
        }
      }
      prevWasBlank = false;
    }
  }

  if (fileType === "ass") {
    const eventIndex = lines.findIndex((line) => line.trim() === "[Events]");
    if (eventIndex !== -1) {
      for (let i = eventIndex; i < lines.length; i++) {
        if (lines[i].startsWith("Format:")) {
          const formatLine = lines[i];
          assContentStartIndex = formatLine.split(",").length - 1;
          formatFound = true;
          break;
        }
      }
    }

    if (!formatFound) {
      const dialogueLines = lines.filter((line) => line.startsWith("Dialogue:")).slice(0, 100);
      if (dialogueLines.length > 0) {
        const commaCounts = dialogueLines.map((line) => line.split(",").length - 1);
        assContentStartIndex = Math.min(...commaCounts);
      }
    }
  }

  lines.forEach((line, index) => {
    let isContent = false;
    let extractedContent = "";
    const trimmedLine = line.trim();

    if (fileType === "srt" || fileType === "vtt") {
      if (!startExtracting) {
        const isTimecode = /^[\d:,]+ --> [\d:,]+/.test(line) || /^[\d:.]+ --> [\d:.]+/.test(line);
        if (isTimecode) {
          startExtracting = true;
        }
      }

      if (startExtracting) {
        if (fileType === "vtt") {
          const isTimecode = /^[\d:.]+ --> [\d:.]+/.test(trimmedLine);
          const isWebVTTHeader = trimmedLine.startsWith("WEBVTT");
          const isComment = trimmedLine.startsWith("#");
          const isVttSkip = vttSkipIndices.has(index);
          isContent = isValidSubtitleLine(line) && !isTimecode && !isWebVTTHeader && !isComment && !isVttSkip;
          // Strip YouTube VTT inline tags: <c>, </c>, and karaoke timestamps like <00:00:06.040>
          extractedContent = line.replace(/<\/?c>/g, "").replace(/<[\d:.]+>/g, "");
        } else {
          const isTimecode = /^[\d:,]+ --> [\d:,]+/.test(trimmedLine);
          isContent = isValidSubtitleLine(line) && !isTimecode;
          extractedContent = line;
        }
      }
    } else if (fileType === "lrc") {
      if (!startExtracting && LRC_TIME_REGEX.test(trimmedLine)) {
        startExtracting = true;
      }

      if (startExtracting) {
        extractedContent = trimmedLine.replace(/\[\d{2}:\d{2}(\.\d{2,3})?\]/g, "").trim();
        // 只有当去除时间标记后内容不为空时，才认为是有效内容
        isContent = isValidSubtitleLine(line);
      }
    } else if (fileType === "ass") {
      if (!startExtracting && trimmedLine.startsWith("Dialogue:")) {
        startExtracting = true;
      }

      if (startExtracting) {
        const parts = line.split(",");
        if (line.startsWith("Dialogue:") && parts.length > assContentStartIndex) {
          extractedContent = parts.slice(assContentStartIndex).join(",").trim();
          isContent = isValidSubtitleLine(line);
        }
      }
    }

    if (isContent) {
      contentLines.push(extractedContent);
      contentIndices.push(index);
    }
  });

  return { contentLines, contentIndices, styleBlockLines, assContentStartIndex };
};

// 将 WebVTT 或 SRT 的时间格式 "00:01:32.783" 或 "00:01:32,783" 转换为 ASS 的时间格式 "0:01:32.78"
// 同时处理有小时和无小时的情况
const TIME_REGEX = /^(?:(\d+):)?(\d{2}):(\d{2})[,.](\d{1,3})$/;
export const convertTimeToAss = (time: string): string => {
  const match = time.match(TIME_REGEX);
  if (!match) return time;
  const [, hours, minutes, seconds, ms] = match;
  // 处理毫秒：确保转换为两位厘秒。如果输入是毫秒（3 位数），取前两位；如果只有一位数如 9，用 0 填充，显示为 09。
  const msValue = ms.length >= 2 ? ms.substring(0, 2) : ms.padStart(2, "0");
  return `${parseInt(hours || "0", 10)}:${minutes}:${seconds}.${msValue}`;
};

// ASS 覆盖标签处理：翻译前剥离，翻译后还原
// 匹配行首连续的 ASS 覆盖标签块，如 {\an8}、{\an8\i1\b1}
const ASS_LEADING_TAGS_REGEX = /^(\{[^}]*\})+/;
// 匹配所有 ASS 覆盖标签块（用于剥离内联标签）
const ASS_ALL_TAGS_REGEX = /\{[^}]*\}/g;
// 匹配 ASS 换行符 \N 和 \n（字面反斜杠+字母，非转义字符）
const ASS_NEWLINE_REGEX = /\\[Nn]/g;

interface AssTagMap {
  /** 行首的覆盖标签，如 "{\an8}" */
  leadingTags: string;
}

/**
 * 翻译前：剥离 ASS 覆盖标签，将 \N/\n 转为真实换行
 * - {\...} 头部标签记录后剥离，内联标签直接剥离
 * - \N/\n 转为 \n，让 AI 自然理解换行
 */
export const prepareAssForTranslation = (contentLines: string[]): { cleanLines: string[]; tagMaps: AssTagMap[] } => {
  const cleanLines: string[] = [];
  const tagMaps: AssTagMap[] = [];

  for (const line of contentLines) {
    // 1. 提取行首的连续覆盖标签
    let leadingTags = "";
    let remaining = line;
    const leadingMatch = line.match(ASS_LEADING_TAGS_REGEX);
    if (leadingMatch) {
      leadingTags = leadingMatch[0];
      remaining = line.substring(leadingTags.length);
    }

    // 2. 剥离剩余文本中的内联覆盖标签
    remaining = remaining.replace(ASS_ALL_TAGS_REGEX, "");

    // 3. 将 ASS 换行符 \N/\n 转为真实换行
    remaining = remaining.replace(ASS_NEWLINE_REGEX, "\n");

    tagMaps.push({ leadingTags });
    cleanLines.push(remaining);
  }

  return { cleanLines, tagMaps };
};

/**
 * 翻译后：将真实换行转回 \N，还原行首覆盖标签
 */
export const restoreAssAfterTranslation = (translatedLines: string[], tagMaps: AssTagMap[]): string[] => {
  return translatedLines.map((line, i) => {
    const map = tagMaps[i];
    if (!map) return line;

    // 1. 将真实换行转回 ASS 硬换行 \N
    let restored = line.replace(/\n/g, "\\N");

    // 2. 还原行首覆盖标签
    if (map.leadingTags) {
      restored = map.leadingTags + restored;
    }

    return restored;
  });
};

// VTT voice tags (`<v Speaker>...</v>`) — common in Teams/BBC/Netflix-style
// captions where each cue is wrapped with the speaker's name. Teams meeting
// VTT splits one cue across multiple lines (opening tag on first, closing on
// last) — we MERGE those into a single LLM call to halve the request count
// and let the model translate the full sentence as one coherent unit, then
// SPLIT the translation back to the original line count for re-assembly.
// The speaker name is metadata and must not be sent to the LLM (otherwise it
// gets translated or the model emits broken hybrid syntax like `[/v>`).
const VTT_OPEN_TAG_REGEX = /^<v[^>]*>/;
const VTT_CLOSE_TAG = "</v>";
// Defensive cap so a malformed cue without a closing tag can't swallow the
// whole transcript into one massive request.
const VTT_MAX_MERGE_LINES = 8;

interface VttTagMap {
  /** Opening tag captured from the start of the cue, e.g. "<v Matteo Fabbri>" */
  speakerTag: string;
  /** Whether the cue ended with </v> */
  hasClosingTag: boolean;
  /** How many original contentLines this merged cue covers (for split-back) */
  originalLineCount: number;
}

export const prepareVttForTranslation = (contentLines: string[]): { cleanLines: string[]; tagMaps: VttTagMap[] } => {
  const cleanLines: string[] = [];
  const tagMaps: VttTagMap[] = [];

  let i = 0;
  while (i < contentLines.length) {
    const firstLine = contentLines[i];
    const openMatch = firstLine.match(VTT_OPEN_TAG_REGEX);
    const speakerTag = openMatch ? openMatch[0] : "";
    let firstStripped = openMatch ? firstLine.substring(speakerTag.length) : firstLine;

    // Single-line cue (open + close on same line, OR no <v> tag at all)
    const firstClosesHere = firstStripped.endsWith(VTT_CLOSE_TAG);
    if (firstClosesHere) {
      firstStripped = firstStripped.substring(0, firstStripped.length - VTT_CLOSE_TAG.length);
    }
    if (firstClosesHere || !speakerTag) {
      // Without a speaker tag we can't reliably detect cue boundaries (plain
      // VTT without voice tags), so each line is its own cue.
      cleanLines.push(firstStripped);
      tagMaps.push({ speakerTag, hasClosingTag: firstClosesHere, originalLineCount: 1 });
      i++;
      continue;
    }

    // Multi-line cue: collect continuation lines until closing tag, a new
    // cue's opening tag, or the safety cap.
    const buffer = [firstStripped];
    let foundClose = false;
    let j = i + 1;
    while (j < contentLines.length && j - i < VTT_MAX_MERGE_LINES) {
      const next = contentLines[j];
      // A new <v Speaker> tag means a new cue started without proper close — bail.
      if (VTT_OPEN_TAG_REGEX.test(next)) break;
      if (next.endsWith(VTT_CLOSE_TAG)) {
        buffer.push(next.substring(0, next.length - VTT_CLOSE_TAG.length));
        foundClose = true;
        j++;
        break;
      }
      buffer.push(next);
      j++;
    }

    cleanLines.push(buffer.join("\n"));
    tagMaps.push({ speakerTag, hasClosingTag: foundClose, originalLineCount: j - i });
    i = j;
  }

  return { cleanLines, tagMaps };
};

export const restoreVttAfterTranslation = (translatedLines: string[], tagMaps: VttTagMap[]): string[] => {
  const restored: string[] = [];

  translatedLines.forEach((translated, i) => {
    const map = tagMaps[i];
    if (!map) {
      restored.push(translated);
      return;
    }

    const expected = map.originalLineCount;
    let parts = (translated ?? "").split("\n");

    // Pad with empties or merge overflow into the last slot so the output line
    // count matches the original — re-assembly maps 1:1 against contentIndices.
    if (parts.length < expected) {
      parts = parts.concat(new Array(expected - parts.length).fill(""));
    } else if (parts.length > expected) {
      const overflow = parts.slice(expected - 1).join(" ");
      parts = [...parts.slice(0, expected - 1), overflow];
    }

    if (map.speakerTag) parts[0] = map.speakerTag + parts[0];
    if (map.hasClosingTag) parts[parts.length - 1] = parts[parts.length - 1] + VTT_CLOSE_TAG;

    for (const p of parts) restored.push(p);
  });

  return restored;
};

// ASS 文件头模板
export const assHeader = `[Script Info]
Title: Bilingual Subtitles
ScriptType: v4.00+
WrapStyle: 0
ScaledBorderAndShadow: Yes
PlayResX: 1920
PlayResY: 1080
Collisions: Normal

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Noto Sans,70,&H00FFFFFF,&H0000FFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,2,30,30,35,1
Style: Secondary,Noto Sans,55,&H003CF7F4,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,2,30,30,35,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;
