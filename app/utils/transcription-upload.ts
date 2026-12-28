import { toast } from "sonner";

export interface TranscriptionSegment {
  start: number;
  end: number;
  text: string;
}

export interface ParsedTranscription {
  segments: TranscriptionSegment[];
  fullText: string;
  format: "srt" | "vtt" | "txt" | "json";
}

export interface ValidationResult {
  isValid: boolean;
  errors: string[];
  warnings: string[];
}

// Parse SRT format
export function parseSRT(content: string): ParsedTranscription {
  const segments: TranscriptionSegment[] = [];
  // Normalize line endings so CRLF cue text does not retain carriage returns.
  const blocks = content.replace(/\r\n?/g, '\n').trim().split(/\n\s*\n/);
  
  for (const block of blocks) {
    const lines = block.trim().split('\n');
    if (lines.length < 2) continue;
    
    // Parse the timestamp wherever it appears in the cue block. SRT identifiers
    // may be non-numeric and cue metadata can add lines before the timestamp.
    const timestampLineIndex = lines.findIndex(line => line.includes('-->'));
    if (timestampLineIndex === -1) continue;
    const timestampMatch = lines[timestampLineIndex].match(/^(\d+:[0-5]\d:[0-5]\d,\d{3})\s*-->\s*(\d+:[0-5]\d:[0-5]\d,\d{3})/);
    if (!timestampMatch) continue;
    
    const start = srtTimeToSeconds(timestampMatch[1]);
    const end = srtTimeToSeconds(timestampMatch[2]);
    const text = lines.slice(timestampLineIndex + 1).join(' ').trim();
    
    segments.push({ start, end, text });
  }
  
  const fullText = segments.map(s => s.text).join(' ');
  return { segments, fullText, format: "srt" };
}

// Parse WebVTT format
export function parseVTT(content: string): ParsedTranscription {
  const segments: TranscriptionSegment[] = [];
  const lines = content.split('\n');
  const timestampPattern = /^((?:\d+:)?[0-5]\d:[0-5]\d\.\d{3})\s*-->\s*((?:\d+:)?[0-5]\d:[0-5]\d\.\d{3})(?=\s|$)/;
  let i = 0;
  
  // Skip WEBVTT header
  while (i < lines.length && !lines[i].includes('-->')) i++;
  
  while (i < lines.length) {
    const line = lines[i].trim();
    
    if (line.includes('-->')) {
      const timestampMatch = line.match(timestampPattern);
      if (timestampMatch) {
        const start = vttTimeToSeconds(timestampMatch[1]);
        const end = vttTimeToSeconds(timestampMatch[2]);
        
        // Collect text lines
        const textLines: string[] = [];
        i++;
        while (i < lines.length && lines[i].trim()) {
          const textLine = lines[i].trim();
          // Timestamp-shaped lines are valid cue text. Preserve consecutive
          // timestamp-shaped payload lines, while retaining support for files
          // that omit the blank line between otherwise ordinary cues.
          if (timestampPattern.test(textLine)) {
            const nextCueMatch = textLine.match(timestampPattern);
            const nextCueStart = nextCueMatch
              ? vttTimeToSeconds(nextCueMatch[1])
              : null;

            // A blank line is the normal cue separator. For VTT files that
            // omit it, retain the legacy adjacent-cue fallback only after
            // ordinary payload text has already been collected and the next
            // cue starts at or after this cue ends. A timestamp-shaped first
            // payload line is text, even when its timestamp is later.
            if (nextCueStart !== null && nextCueStart >= end && textLines.length > 0) break;
          }
          textLines.push(textLine);
          i++;
        }
        
        if (textLines.length > 0) {
          segments.push({ start, end, text: textLines.join(' ') });
        }

        // Keep an actual timestamp line for the next cue to process.
        if (i < lines.length && timestampPattern.test(lines[i].trim())) continue;
      }
    }
    i++;
  }
  
  const fullText = segments.map(s => s.text).join(' ');
  return { segments, fullText, format: "vtt" };
}

// Parse plain text (with optional timestamps)
export function parseTXT(content: string): ParsedTranscription {
  const lines = content.trim().split('\n');
  const segments: TranscriptionSegment[] = [];
  let currentTime = 0;
  
  for (const line of lines) {
    const trimmedLine = line.trim();
    if (!trimmedLine) continue;
    
    // Check for timestamp format [00:00:00] or (00:00:00)
    const timestampMatch = trimmedLine.match(/^[\[(](\d{2}:\d{2}:\d{2})[\])]\s*(.*)/);
    
    if (timestampMatch) {
      const time = simpleTimeToSeconds(timestampMatch[1]);
      const text = timestampMatch[2].trim();
      
      if (segments.length > 0) {
        segments[segments.length - 1].end = time;
      }
      
      segments.push({ start: time, end: time + 5, text }); // Default 5s duration
      currentTime = time;
    } else {
      // No timestamp, append to previous or create new
      if (segments.length > 0) {
        segments[segments.length - 1].text += ' ' + trimmedLine;
      } else {
        segments.push({ start: 0, end: 5, text: trimmedLine });
      }
    }
  }
  
  const fullText = segments.map(s => s.text).join(' ');
  return { segments, fullText, format: "txt" };
}

// Parse JSON format
export function parseJSON(content: string): ParsedTranscription {
  try {
    const data = JSON.parse(content);
    
    // Support different JSON structures
    let segments: TranscriptionSegment[] = [];
    
    if (Array.isArray(data)) {
      segments = data.map(item => {
        if (!item || typeof item !== 'object') {
          throw new Error('Invalid JSON format');
        }
        const startValue = item.start !== undefined ? item.start : item.startTime;
        const start = normalizeJSONTimestamp(startValue, 0);
        if (start === null) {
          throw new Error('Invalid JSON timestamp');
        }

        const endValue = item.end !== undefined ? item.end : item.endTime;
        const end = normalizeJSONTimestamp(endValue, start + 5);
        if (end === null) {
          throw new Error('Invalid JSON timestamp');
        }

        const textValue = item.text !== undefined
          ? item.text
          : item.content !== undefined
            ? item.content
            : item.transcript;
        if (typeof textValue !== 'string' || textValue.trim() === '') {
          throw new Error('Invalid JSON format');
        }

        return {
          start,
          end,
          text: textValue
        };
      });
    } else if (data && Object.prototype.hasOwnProperty.call(data, 'segments')) {
      if (!Array.isArray(data.segments)) {
        throw new Error('Invalid JSON format');
      }
      segments = parseJSON(JSON.stringify(data.segments)).segments;
    } else if (data && Object.prototype.hasOwnProperty.call(data, 'transcript')) {
      // Single transcript field
      if (typeof data.transcript !== 'string' || data.transcript.trim() === '') {
        throw new Error('Invalid JSON format');
      }
      segments = [{ start: 0, end: 60, text: data.transcript }];
    } else {
      throw new Error('Invalid JSON format');
    }
    
    const fullText = segments.map(s => s.text).join(' ');
    return { segments, fullText, format: "json" };
  } catch (error) {
    throw new Error('Invalid JSON format');
  }
}

function normalizeJSONTimestamp(value: unknown, defaultValue: number): number | null {
  if (value === undefined) return defaultValue;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const normalized = Number(value);
  return Number.isFinite(normalized) ? normalized : null;
}

// Main parser function
export async function parseTranscriptionFile(file: File): Promise<ParsedTranscription> {
  const text = await file.text();
  const extension = file.name.split('.').pop()?.toLowerCase();
  
  try {
    switch (extension) {
      case 'srt':
        return parseSRT(text);
      case 'vtt':
      case 'webvtt':
        return parseVTT(text);
      case 'txt':
        return parseTXT(text);
      case 'json':
        return parseJSON(text);
      default:
        // Try to auto-detect format
        if (text.trim().startsWith('WEBVTT')) {
          return parseVTT(text);
        } else if (text.includes('-->')) {
          return parseSRT(text);
        } else if (text.trim().startsWith('{') || text.trim().startsWith('[')) {
          return parseJSON(text);
        } else {
          return parseTXT(text);
        }
    }
  } catch (error) {
    throw new Error(`Failed to parse ${extension?.toUpperCase() || 'file'}: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
}

// Validate transcription
export function validateTranscription(
  transcription: ParsedTranscription,
  videoDuration?: number
): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  
  // Check if empty
  if (!transcription.segments.length || !transcription.fullText.trim()) {
    errors.push("Transcription file is empty");
  }
  
  // Check file size (rough estimate)
  if (transcription.fullText.length > 1000000) {
    warnings.push("Transcription is very large (>1MB of text)");
  }
  
  // Validate timestamps
  const hasNonFiniteTimestamp = transcription.segments.some(
    (segment) => !Number.isFinite(segment.start) || !Number.isFinite(segment.end)
  );
  if (hasNonFiniteTimestamp) {
    errors.push("Some subtitles have a non-finite timestamp");
  }

  const hasNegativeTimestamp = transcription.segments.some(
    (segment) => segment.start < 0 || segment.end < 0
  );
  if (hasNegativeTimestamp) {
    errors.push("Some subtitles have a negative timestamp");
  }

  const hasReversedSegment = transcription.segments.some(
    (segment) => segment.end < segment.start
  );
  if (hasReversedSegment) {
    errors.push("Some subtitles have an end timestamp before their start timestamp");
  }

  if (videoDuration !== undefined && videoDuration !== null && transcription.segments.length > 0) {
    const hasOutOfRangeSegment = transcription.segments.some(
      (segment) => segment.end > videoDuration + 5
    );
    if (hasOutOfRangeSegment) {
      warnings.push(`Timestamps exceed video duration (${formatTime(videoDuration)})`);
    }
  }
  
  // Check for overlapping segments
  const segmentsByStart = [...transcription.segments].sort((a, b) => a.start - b.start);
  for (let i = 1; i < segmentsByStart.length; i++) {
    if (segmentsByStart[i].start < segmentsByStart[i - 1].end) {
      warnings.push("Some subtitles have overlapping timestamps");
      break;
    }
  }
  
  // Check for very long segments
  const longSegments = transcription.segments.filter(s => s.text.length > 200);
  if (longSegments.length > 0) {
    warnings.push(`${longSegments.length} subtitle(s) are very long (>200 chars)`);
  }
  
  return {
    isValid: errors.length === 0,
    errors,
    warnings
  };
}

// Time conversion helpers
function srtTimeToSeconds(time: string): number {
  const [hours, minutes, secondsMs] = time.split(':');
  const [seconds, ms] = secondsMs.split(',');
  return parseInt(hours) * 3600 + parseInt(minutes) * 60 + parseInt(seconds) + parseInt(ms) / 1000;
}

function vttTimeToSeconds(time: string): number {
  const parts = time.split(':');
  const [hours, minutes, secondsMs] = parts.length === 2 ? ['0', ...parts] : parts;
  const [seconds, ms] = secondsMs.split('.');
  return parseInt(hours) * 3600 + parseInt(minutes) * 60 + parseInt(seconds) + parseInt(ms) / 1000;
}

function simpleTimeToSeconds(time: string): number {
  const parts = time.split(':');
  if (parts.length === 3) {
    return parseInt(parts[0]) * 3600 + parseInt(parts[1]) * 60 + parseInt(parts[2]);
  } else if (parts.length === 2) {
    return parseInt(parts[0]) * 60 + parseInt(parts[1]);
  }
  return parseInt(parts[0]);
}

function formatTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }
  return `${m}:${s.toString().padStart(2, '0')}`;
}

// Show validation results to user
export function showValidationResults(validation: ValidationResult) {
  if (!validation.isValid) {
    validation.errors.forEach(error => {
      toast.error(error);
    });
    return false;
  }
  
  validation.warnings.forEach(warning => {
    toast.warning(warning);
  });
  
  return true;
}
