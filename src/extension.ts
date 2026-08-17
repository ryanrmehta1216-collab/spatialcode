/**
 * SpatialCode - Main Extension Entry Point
 *
 * A VS Code extension that generates 3D spatial audio cues based on
 * real-time AST analysis. Designed for visually impaired developers
 * to "hear" code structure through spatial audio.
 *
 * Architecture:
 *   1. Extension Host (Node.js):
 *      - Tracks cursor position changes via onDidChangeTextEditorSelection
 *      - Parses code using web-tree-sitter WASM
 *      - Calculates AST scope depth at cursor position
 *      - Sends depth data to hidden webview
 *
 *   2. Hidden Webview (Browser / Web Audio API):
 *      - Receives depth data from extension host
 *      - Synthesizes 3D spatial audio cues:
 *        - PannerNode for left/right panning (deeper = further right)
 *        - OscillatorNode for pitch modulation (deeper = lower pitch)
 *        - GainNode envelope for non-intrusive short tones
 *
 * Audio Mapping:
 *   Scope Depth 0 (top-level) -> Center pan, high pitch (880 Hz)
 *   Scope Depth 1             -> Slight right pan, medium-high pitch
 *   Scope Depth 2             -> More right pan, medium pitch
 *   Scope Depth 3+            -> Far right pan, low pitch
 *
 * Accessibility: Handles browser autoplay restrictions gracefully
 * with an "Enable Audio" UI prompt.
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { AstParser, SUPPORTED_LANGUAGE_IDS } from './ast-parser';
import type { IncrementalEdit, ParseContext } from './ast-parser';
import { AudioWebviewManager } from './audio-webview';
import {
  buildNarration,
  contentChangeToEdit,
  debounce,
  EXT_TO_LANGUAGE,
} from './host-utils';
import {
  buildHelpSpeech,
  cleanDiagnosticMessage,
  cleanTerminalOutput,
} from './text-utils';
import type {
  AudioCueMessage,
  ConstructInfo,
  ReadSegment,
  Verbosity,
} from './types';

// Extension-global state
let astParser: AstParser | undefined;
let audioManager: AudioWebviewManager | undefined;
let statusBarItem: vscode.StatusBarItem | undefined;
let lastScopeDepth = -1;
let lastLanguage: string = '';
let lastLineNumber = -1;
/** Construct stack from the previous cursor position (GPS enter/leave). */
let lastConstructStack: ConstructInfo[] = [];
/** Statement under the cursor on the previous move (everywhere-narration). */
let lastNodeId = '';
/** Guard so the "click Enable Audio" prompt fires at most once per session. */
let audioPromptShown = false;
/** URI of the file we last announced when the active editor changed. */
let lastAnnouncedUri = '';
/** Whether the one-time spoken startup welcome has been delivered. */
let welcomeSpoken = false;
/** Guard so the "no speech synthesis" warning shows at most once per session. */
let speechUnavailableWarned = false;
/**
 * Pending incremental-parse edits per document, accumulated between parses.
 * Each entry records the document version the edits were recorded at, so a
 * ParseContext always matches the text snapshot it is paired with. The
 * parser reuses its cached tree only when EXACTLY ONE edit happened since
 * the last parse (see treeFor in ast-parser.ts); anything else falls back
 * to a full re-parse, so correctness never depends on this bookkeeping.
 */
const pendingEdits = new Map<
  string,
  { version: number; edits: IncrementalEdit[] }
>();
/**
 * Monotonic epoch that invalidates stale in-flight cursor parses: a result
 * that resolves after a newer cursor move started is discarded entirely.
 */
let cursorEpoch = 0;
/** Files already announced as unsupported (one notice per file per session). */
const announcedUnsupportedFiles = new Set<string>();

/**
 * Output channel for visible diagnostics.
 * The hidden devtools console is not easy to reach; this channel
 * makes every parse/cue/error visible in View → Output → SpatialCode.
 */
const outputChannel = vscode.window.createOutputChannel('SpatialCode');

/** Write a diagnostic line to both the Output channel and the console. */
function log(message: string): void {
  const line = `[${new Date().toLocaleTimeString()}] ${message}`;
  outputChannel.appendLine(line);
  console.log(`[SpatialCode] ${message}`);
}

/**
 * Build a ParseContext for a document from the pending edits recorded
 * since the last parse. The version is read at call time so it always
 * matches the text snapshot it will be paired with (see withDocParse).
 */
function parseContextFor(doc: vscode.TextDocument): ParseContext {
  const pending = pendingEdits.get(doc.uri.toString());
  const edits =
    pending && pending.version === doc.version ? pending.edits : undefined;
  return { uri: doc.uri.toString(), version: doc.version, edits };
}

/**
 * Run a parse against the active document with a ParseContext that matches
 * the text snapshot, then consume the pending edits so the next single
 * edit can take the incremental fast path again.
 */
async function withDocParse<T>(
  doc: vscode.TextDocument,
  parse: (ctx: ParseContext) => Promise<T>
): Promise<T> {
  const ctx = parseContextFor(doc);
  const result = await parse(ctx);
  if (doc.version !== ctx.version) {
    // The document changed while we parsed — the incremental tree (if one
    // was applied) no longer matches the current text. Discard the cache
    // so the next parse starts from a full re-parse.
    astParser?.invalidateDoc(doc.uri.toString());
  } else {
    // The parse is current — consume the pending edits so the next single
    // edit can take the incremental fast path.
    pendingEdits.delete(doc.uri.toString());
  }
  return result;
}

/**
 * Activate the SpatialCode extension.
 * Called by VS Code when the extension activates.
 *
 * @param context - The extension context provided by VS Code
 */
export function activate(context: vscode.ExtensionContext): void {
  log('Activating...');
  outputChannel.show(true); // Peek the diagnostics channel once at startup

  // ── 1. Initialize components ────────────────────────────────────────

  astParser = new AstParser(context.extensionPath, {
    log: (msg: string) => log(msg),
    error: (msg: string) => log(`ERROR: ${msg}`),
  });
  audioManager = new AudioWebviewManager(
    context.extensionUri,
    (msg: string) => log(msg),
    () => {
      // The webview confirms it's listening by sending 'audio-ready'.
      // Re-push settings (anything posted before the script loaded is
      // lost to the load-time race) and deliver the one-time welcome.
      syncSpeechSettings();
      maybeSpeakWelcome();
    },
    (payload: string) => {
      // The system has no text-to-speech at all: a blind user would hear
      // nothing with no explanation. Warn once (visual + log — there is
      // no voice to speak with).
      if (payload === 'unavailable' && !speechUnavailableWarned) {
        speechUnavailableWarned = true;
        log('No speech synthesis available on this system — narration will be silent');
        vscode.window.showWarningMessage(
          'SpatialCode: no text-to-speech voice is available on this system. Spoken narration will be silent.'
        );
      }
    }
  );

  // ── 2. Status bar indicator ─────────────────────────────────────────

  statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100
  );
  statusBarItem.text = '$(symbol-namespace) SpatialCode';
  statusBarItem.tooltip = 'SpatialCode - 3D Spatial Audio for Code';
  statusBarItem.command = 'spatial-code.toggleAudio';
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);

  // Reflect the true enabled state immediately (e.g. show "[Disabled]" if off)
  updateStatusBar(isSpatialCodeEnabled());

  // ── 3. Register commands ────────────────────────────────────────────

  // Toggle audio on/off
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.toggleAudio', async () => {
      const config = vscode.workspace.getConfiguration('spatialCode');
      const current = config.get<boolean>('enabled', true);
      await config.update('enabled', !current, vscode.ConfigurationTarget.Global);
      // Speak the result too — an info box is invisible to a blind user.
      const message = `SpatialCode audio ${!current ? 'enabled' : 'disabled'}.`;
      audioManager?.postSpeech(message);
      vscode.window.showInformationMessage(message);
    })
  );

  // Manually initialize audio (useful if autoplay blocked)
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.initAudio', async () => {
      if (audioManager) {
        audioManager.createOrShow();
        audioManager.postSpeech('SpatialCode audio engine initialized.');
        vscode.window.showInformationMessage(
          'SpatialCode audio engine initialized'
        );
      }
    })
  );

  // Speak the current line aloud — paraphrased, never raw code
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.speakLine', async () => {
      const editor = vscode.window.activeTextEditor;
      // Capture the narrowed ref: inside the async callback, TS can no longer
      // guarantee the module-level `let` variables are still defined.
      const manager = audioManager;
      const parser = astParser;
      if (!editor || !manager || !parser) return;
      const line = editor.selection.active.line;
      const lineText = editor.document.lineAt(line).text.trim();
      if (!lineText) {
        manager.postSpeech(`Line ${line + 1}: blank`);
        return;
      }
      // Paraphrase the line in plain English — never dump raw symbols.
      const label = await parser.paraphraseLine(
        lineText,
        line,
        editor.document.languageId
      );
      log(`Speak line → ${label}`);
      manager.postSpeech(label);
    })
  );

  // Speak the nearest enclosing construct (function/class/etc.)
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.speakFunction', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !astParser || !audioManager) return;
      const doc = editor.document;
      const parser = astParser;
      const manager = audioManager;
      const { active } = editor.selection;
      const result = await withDocParse(doc, (ctx) =>
        parser.describeAtCursor(
          doc.getText(),
          active.line,
          active.character,
          doc.languageId,
          ctx
        )
      );
      // speechText is already a rich human sentence ("This is the function
      // fetchData, which takes..."), so just anchor it to the line number.
      const text =
        result.constructFamily !== 'other'
          ? `On line ${active.line + 1}. ${result.speechText}`
          : result.speechText;
      log(`Speak construct → ${text}`);
      manager.postSpeech(text);
    })
  );

  // Hear the whole file structure as a spoken outline
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.speakOutline', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !astParser || !audioManager) return;
      const doc = editor.document;
      const parser = astParser;
      const manager = audioManager;
      const outline = await withDocParse(doc, (ctx) =>
        parser.getOutline(doc.getText(), doc.languageId, ctx)
      );
      log(`Speak outline → ${outline.speechText}`);
      manager.postSpeech(outline.speechText);
    })
  );

  // Read the current function aloud with structure-aware narration
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.readFunction', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !astParser || !audioManager) return;
      const doc = editor.document;
      const parser = astParser;
      const manager = audioManager;
      const { active } = editor.selection;
      const script = await withDocParse(doc, (ctx) =>
        parser.readFunctionAt(
          doc.getText(),
          active.line,
          active.character,
          doc.languageId,
          ctx
        )
      );
      log(`Read function → ${script.segments.length} segments`);
      manager.postReadScript(script.segments);
    })
  );

  // Read the whole file aloud with structure-aware narration
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.readFile', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !astParser || !audioManager) return;
      // Capture the narrowed refs: inside the async closures, TS can no
      // longer guarantee the module-level `let` variables are defined.
      const parser = astParser;
      const manager = audioManager;
      const doc = editor.document;
      const text = doc.getText();
      const languageId = doc.languageId;
      // Both parses share one ParseContext (same version), so the second
      // call reuses the first call's cached tree — one parse, not two.
      const script = await withDocParse(doc, (ctx) =>
        parser.buildReadScript(text, languageId, undefined, undefined, ctx)
      );
      // Tell the listener what the file depends on before reading it, so
      // the whole-file narration is self-contained.
      const imports = await withDocParse(doc, (ctx) =>
        parser.extractImports(text, languageId, ctx)
      );
      const importWords =
        imports.length > 0 ? ` It imports ${imports.join(', ')}.` : '';
      log(`Read file → ${script.segments.length} segments`);
      manager.postReadScript(
        script.segments,
        `Whole file.${importWords} ${script.speechText}`
      );
    })
  );

  // Tour the whole file: a short, simple block-by-block explanation
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.tourFile', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !astParser || !audioManager) return;
      const parser = astParser;
      const manager = audioManager;
      const doc = editor.document;
      const text = doc.getText();
      const languageId = doc.languageId;
      // Same shared-context pattern as readFile: reuse the cached tree.
      const script = await withDocParse(doc, (ctx) =>
        parser.buildReadScript(text, languageId, undefined, undefined, ctx)
      );
      const imports = await withDocParse(doc, (ctx) =>
        parser.extractImports(text, languageId, ctx)
      );
      const importWords =
        imports.length > 0 ? ` It imports ${imports.join(', ')}.` : '';
      log(`Tour file → ${script.segments.length} segments`);
      manager.postReadScript(
        script.segments,
        `File tour.${importWords} ${script.speechText}`
      );
    })
  );

  // Tour the whole codebase: file-by-file structure across the workspace
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.tourCodebase', async () => {
      const manager = audioManager;
      const parser = astParser;
      if (!manager || !parser) return;
      const segments = await buildCodebaseTour(parser);
      if (segments.length === 0) {
        manager.postSpeech('No supported code files found in this workspace.');
        return;
      }
      log(`Tour codebase → ${segments.length} segments`);
      manager.postReadScript(segments, `Codebase tour. ${segments.filter((s) => s.boundary === 'enter').length} files.`);
    })
  );

  // Hear the file's structure as an audio-map flyover
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.hearMap', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !astParser || !audioManager) return;
      const doc = editor.document;
      const parser = astParser;
      const manager = audioManager;
      const outline = await withDocParse(doc, (ctx) =>
        parser.getOutline(doc.getText(), doc.languageId, ctx)
      );
      log(`Hear map → ${outline.entries.length} entries`);
      manager.postMap(outline.entries);
    })
  );

  // Jump to the next/previous definition with spoken confirmation
  const jumpToDefinition = (offset: 1 | -1): void => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !astParser || !audioManager) return;
    // Capture the narrowed refs: inside the async callback, TS can no longer
    // guarantee the module-level `let` variables are still defined.
    const manager = audioManager;
    const parser = astParser;
    const { active } = editor.selection;
    const cursorLine = active.line + 1;
    void withDocParse(editor.document, (ctx) =>
      parser.getOutline(editor.document.getText(), editor.document.languageId, ctx)
    )
      .then((outline) => {
        if (!outline.success || outline.entries.length === 0) {
          manager.postSpeech('No definitions found in this file.');
          return;
        }
        const entries = outline.entries;
        // "Next" must be strictly AFTER the cursor: standing on a definition
        // and pressing next should advance to the following one, not re-announce
        // the one you're already on. "Previous" stays at-or-before so it can
        // clamp to the first definition without wrapping past it.
        const atOrAfter = (e: { line: number }): boolean => e.line >= cursorLine;
        const strictlyAfter = (e: { line: number }): boolean => e.line > cursorLine;
        let idx = entries.findIndex(offset === 1 ? strictlyAfter : atOrAfter);
        if (offset === 1) {
          if (idx === -1) idx = 0; // wrap around to the first
        } else {
          idx = idx === -1 ? entries.length - 1 : Math.max(0, idx - 1);
        }
        const target = entries[idx];
        const pos = new vscode.Position(target.line - 1, 0);
        editor.selection = new vscode.Selection(pos, pos);
        editor.revealRange(
          new vscode.Range(pos, pos),
          vscode.TextEditorRevealType.InCenter
        );
        const speech = `${target.label}${target.name ? ` ${target.name}` : ' (unnamed)'} on line ${target.line}.`;
        log(`Jump ${offset === 1 ? 'next' : 'prev'} → ${speech}`);
        manager.postSpeech(speech);
      })
      .catch((error) => {
        log(
          `Jump failed: ${error instanceof Error ? error.message : String(error)}`
        );
      });
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.jumpNext', () =>
      jumpToDefinition(1)
    ),
    vscode.commands.registerCommand('spatial-code.jumpPrev', () =>
      jumpToDefinition(-1)
    )
  );

  // Where is the identifier under the cursor defined?
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.whereIsDefined', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !astParser || !audioManager) return;
      const { active } = editor.selection;
      const wordRange = editor.document.getWordRangeAtPosition(active);
      const word = wordRange ? editor.document.getText(wordRange) : '';
      if (!word) {
        audioManager.postSpeech('No identifier under the cursor.');
        return;
      }
      const doc = editor.document;
      const parser = astParser;
      const def = await withDocParse(doc, (ctx) =>
        parser.findDefinition(
          doc.getText(),
          doc.languageId,
          word,
          ctx
        )
      );
      log(`Where is '${word}' → ${def.speechText}`);
      audioManager.postSpeech(def.speechText);
    })
  );

  // Where am I? — complete spoken orientation: file, position, the
  // constructs you're inside (with their rich descriptions), and what the
  // statement under the cursor does.
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.whereAmI', async () => {
      const editor = vscode.window.activeTextEditor;
      const manager = audioManager;
      const parser = astParser;
      if (!editor || !manager || !parser) return;
      const { active } = editor.selection;
      const result = await withDocParse(editor.document, (ctx) =>
        parser.describeAtCursor(
          editor.document.getText(),
          active.line,
          active.character,
          editor.document.languageId,
          ctx
        )
      );
      if (!result.success) {
        manager.postSpeech(result.speechText);
        return;
      }
      const base = path.basename(editor.document.uri.fsPath);
      const where =
        result.constructStack.length > 0
          ? `You are inside ${result.constructStack
              .map((c) => c.detail)
              .join(' and ')}.`
          : 'You are at the top level of the file.';
      const linePart = result.lineSpeech
        ? `Line ${active.line + 1}. ${result.lineSpeech}`
        : `Line ${active.line + 1} is blank.`;
      const speech = `File ${base}, line ${active.line + 1}, column ${active.character + 1}. ${where} ${linePart}`;
      log(`Where am I → ${speech}`);
      manager.postSpeech(speech);
    })
  );

  // Stop talking — hard-cancels speech, a read script, or the audio map.
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.stopSpeech', () => {
      audioManager?.postControlMessage('stop-speech');
      log('Stop speech');
    })
  );

  // Speak slower / faster. Adjusts the speechRate setting in small steps;
  // the config-change listener pushes the new rate to the webview, and we
  // confirm aloud so a blind user hears the change.
  const adjustSpeechRate = (delta: number): void => {
    const manager = audioManager;
    if (!manager) return;
    const config = vscode.workspace.getConfiguration('spatialCode');
    const current = config.get<number>('speechRate', 1);
    const next = Math.min(
      2,
      Math.max(0.5, Math.round((current + delta) * 10) / 10)
    );
    void config.update('speechRate', next, vscode.ConfigurationTarget.Global);
    manager.postSpeech(`Speech rate set to ${next}.`);
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.slowerSpeech', () =>
      adjustSpeechRate(-0.1)
    ),
    vscode.commands.registerCommand('spatial-code.fasterSpeech', () =>
      adjustSpeechRate(0.1)
    )
  );

  // Jump to a definition by name: type a name, get a spoken match.
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.jumpTo', async () => {
      const editor = vscode.window.activeTextEditor;
      const manager = audioManager;
      const parser = astParser;
      if (!editor || !manager || !parser) return;
      const input = await vscode.window.showInputBox({
        prompt: 'Jump to which definition?',
        placeHolder: 'Type a function or class name',
      });
      const query = (input ?? '').trim().toLowerCase();
      if (!query) return;
      const outline = await withDocParse(editor.document, (ctx) =>
        parser.getOutline(editor.document.getText(), editor.document.languageId, ctx)
      );
      if (!outline.success || outline.entries.length === 0) {
        manager.postSpeech('No definitions found in this file.');
        return;
      }
      const named = outline.entries.filter((e) => e.name);
      const exact = named.filter((e) => e.name.toLowerCase() === query);
      const starts = named.filter((e) => e.name.toLowerCase().startsWith(query));
      const includes = named.filter((e) => e.name.toLowerCase().includes(query));
      const matches =
        exact.length > 0 ? exact : starts.length > 0 ? starts : includes;
      if (matches.length === 0) {
        const names = named
          .slice(0, 10)
          .map((e) => `${e.name} on line ${e.line}`)
          .join(', ');
        manager.postSpeech(`No definition named ${input}. The file has ${names}.`);
        return;
      }
      const target = matches[0];
      const pos = new vscode.Position(target.line - 1, 0);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(
        new vscode.Range(pos, pos),
        vscode.TextEditorRevealType.InCenter
      );
      const extra =
        matches.length > 1
          ? ` There are ${matches.length} matches; jumped to the first.`
          : '';
      const speech = `${target.label} ${target.name} on line ${target.line}.${target.detail ? ` ${target.detail}.` : ''}${extra}`;
      log(`Jump to → ${speech}`);
      manager.postSpeech(speech);
    })
  );

  // Read the current selection aloud, paraphrased line by line.
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.readSelection', async () => {
      const editor = vscode.window.activeTextEditor;
      const manager = audioManager;
      const parser = astParser;
      if (!editor || !manager || !parser) return;
      const sel = editor.selection;
      if (sel.isEmpty) {
        manager.postSpeech(
          'Nothing selected. Select some lines first, then try again.'
        );
        return;
      }
      const startLine = sel.start.line;
      const endLine = sel.end.line;
      const total = endLine - startLine + 1;
      const MAX = 40;
      const shown = Math.min(total, MAX);
      // Truncation info goes in the read-script INTRO, not a separate
      // postSpeech — playReadScript cancels ongoing narration the moment
      // it starts, so a separate notice would be cut off before it's heard.
      const intro =
        total > MAX
          ? `Selection, ${shown} of ${total} lines.`
          : `Selection, ${shown} line${shown === 1 ? '' : 's'}.`;
      const segments: ReadSegment[] = [];
      for (let line = startLine; line < startLine + shown; line++) {
        const text = editor.document.lineAt(line).text;
        if (!text.trim()) continue;
        segments.push({
          text: await parser.paraphraseLine(text, line, editor.document.languageId),
          depth: 0,
          boundary: 'statement',
        });
      }
      log(`Read selection → ${segments.length} lines`);
      manager.postReadScript(segments, intro);
    })
  );

  // Hear which TTS voices are installed on this system, so voiceName can
  // be set to one of them (e.g. "Microsoft David - English (United States)").
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.listVoices', () => {
      const manager = audioManager;
      if (!manager) return;
      const voices = manager.availableVoices;
      if (voices.length === 0) {
        manager.postSpeech(
          'No voices have been reported yet. Your system may not have text-to-speech installed.'
        );
        return;
      }
      const first = voices
        .slice(0, 12)
        .map((v, i) => `${i + 1}. ${v}`)
        .join('. ');
      const more =
        voices.length > 12 ? ` And ${voices.length - 12} more.` : '';
      const speech = `Available voices: ${first}.${more}`;
      log(`List voices → ${voices.length} found`);
      manager.postSpeech(speech);
    })
  );

  // Pick a narration voice with arrow keys: quick-pick over the reported
  // voices, then persist the selection to the voiceName setting.
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.pickVoice', async () => {
      const manager = audioManager;
      if (!manager) return;
      const voices = manager.availableVoices;
      if (voices.length === 0) {
        manager.postSpeech(
          'No voices have been reported yet. Your system may not have text-to-speech installed.'
        );
        return;
      }
      const chosen = await vscode.window.showQuickPick(voices, {
        placeHolder: 'Choose the narration voice',
      });
      if (!chosen) return;
      const config = vscode.workspace.getConfiguration('spatialCode');
      await config.update(
        'voiceName',
        chosen,
        vscode.ConfigurationTarget.Global
      );
      const speech = `Narration voice set to ${chosen}.`;
      log(`Pick voice → ${chosen}`);
      manager.postSpeech(speech);
    })
  );

  // Open the spoken-transcript log (the SpatialCode output channel), for
  // reviewing what was said or for sighted collaborators to read along.
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.showTranscript', () => {
      outputChannel.show(true);
      audioManager?.postSpeech(
        'Opening the SpatialCode transcript in the output panel.'
      );
    })
  );

  // Help: speak the full command cheat-sheet aloud (and show a short box).
  context.subscriptions.push(
    vscode.commands.registerCommand('spatial-code.showInfo', () => {
      audioManager?.postSpeech(buildHelpSpeech());
      vscode.window.showInformationMessage(
        'SpatialCode: 3D Spatial Audio for Code',
        { modal: false }
      );
    })
  );

  // ── 4. Cursor position tracking ─────────────────────────────────────

  const handleCursorMove = debounce(
    async (editor: vscode.TextEditor) => {
      await onCursorMoved(editor);
    },
    50 // 50ms debounce to avoid excessive parsing during rapid cursor movement
  );

  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorSelection((event) => {
      if (!isSpatialCodeEnabled()) return;

      const editor = event.textEditor;
      if (!editor || editor.document.isUntitled) return;

      const languageId = editor.document.languageId;
      if (!isSupportedLanguage(languageId)) return;

      handleCursorMove(editor);
    })
  );

  // ── 4.5 Active-file announcements ───────────────────────────────────
  // Opening a different file is silent today — a blind developer in a big
  // workspace can't tell what they just landed on until they move the
  // cursor. Announce the file name plus a compact structure summary
  // whenever the active editor switches to a different file.
  let fileAnnounceTimer: ReturnType<typeof setTimeout> | undefined;
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((event) => {
      if (!isSpatialCodeEnabled() || getVerbosity() === 'whisper') return;
      const manager = audioManager;
      const parser = astParser;
      const editor = event;
      if (!manager || !parser || !editor) return;
      const doc = editor.document;
      if (doc.isUntitled) return;
      const uri = doc.uri.toString();
      if (uri === lastAnnouncedUri) return; // same file re-focused — stay quiet
      lastAnnouncedUri = uri;
      // Unsupported languages: one short spoken notice per file per session
      // so silence on a .json/.md file is never mistaken for a broken
      // extension. Toggleable via spatialCode.announceUnsupported.
      if (!isSupportedLanguage(doc.languageId)) {
        if (getAnnounceUnsupported() && !announcedUnsupportedFiles.has(uri)) {
          announcedUnsupportedFiles.add(uri);
          const base = path.basename(doc.uri.fsPath);
          const speech =
            `File ${base}. This file type is not supported by SpatialCode. ` +
            'Supported types: JavaScript, TypeScript, Python, C, C plus plus, ' +
            'Go, Rust, and Ruby.';
          log(`Unsupported file → ${speech}`);
          manager.postSpeech(speech);
        }
        return;
      }
      // Small delay so focus flicker across two editors doesn't double-announce.
      if (fileAnnounceTimer) clearTimeout(fileAnnounceTimer);
      fileAnnounceTimer = setTimeout(() => {
        void announceActiveFile(editor, manager, parser);
      }, 250);
    })
  );

  // ── 5. Document change tracking ─────────────────────────────────────
  // Re-parse when the document content changes

  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (!isSpatialCodeEnabled()) return;

      const editor = vscode.window.activeTextEditor;
      if (!editor || event.document !== editor.document) return;

      const languageId = editor.document.languageId;
      if (!isSupportedLanguage(languageId)) return;

      // Record the content changes as incremental-parse edits so the next
      // parse can reuse the previous tree instead of re-parsing the file.
      const uri = event.document.uri.toString();
      const pending = pendingEdits.get(uri) ?? { version: 0, edits: [] };
      for (const change of event.contentChanges) {
        pending.edits.push(contentChangeToEdit(change));
      }
      // Cap the accumulation so long sessions can't grow it unbounded; the
      // parser only uses the single-edit fast path anyway.
      if (pending.edits.length > 12) {
        pending.edits.splice(0, pending.edits.length - 12);
      }
      pending.version = event.document.version;
      pendingEdits.set(uri, pending);

      handleCursorMove(editor);
    })
  );

  // Drop edit bookkeeping when a document closes so long sessions can't
  // accumulate stale entries for closed files.
  context.subscriptions.push(
    vscode.workspace.onDidCloseTextDocument((doc) => {
      pendingEdits.delete(doc.uri.toString());
    })
  );

  // ── 5.5 Diagnostics announcements ────────────────────────────────────
  // Speak errors and warnings aloud as they appear in the active document,
  // so a blind developer hears problems the moment they happen.

  /** uri → set of already-spoken "line:message" signatures. */
  const spokenDiagnostics = new Map<string, Set<string>>();

  const announceDiagnostics = debounce(async (uri: vscode.Uri) => {
    const manager = audioManager;
    if (!manager || !isDiagnosticsEnabled()) return;
    const problems = vscode.languages.getDiagnostics(uri).filter(
      (d) =>
        d.severity === vscode.DiagnosticSeverity.Error ||
        d.severity === vscode.DiagnosticSeverity.Warning
    );
    if (problems.length === 0) return;
    const key = uri.toString();
    const spoken = spokenDiagnostics.get(key) ?? new Set<string>();

    // Prune signatures that no longer exist so a fixed-then-returning
    // error is announced again — not only after a save.
    const liveSigs = new Set(
      problems.map((d) => `${d.range.start.line}:${d.message}`)
    );
    for (const sig of spoken) {
      if (!liveSigs.has(sig)) spoken.delete(sig);
    }

    // Walk ALL problems (not just the first 5) so a new error past the
    // previously-spoken ones still gets announced; cap speech at 5.
    const fresh: string[] = [];
    for (const d of problems) {
      if (fresh.length >= 5) break;
      const sig = `${d.range.start.line}:${d.message}`;
      if (spoken.has(sig)) continue;
      spoken.add(sig);
      const sev =
        d.severity === vscode.DiagnosticSeverity.Error ? 'Error' : 'Warning';
      fresh.push(`${sev} on line ${d.range.start.line + 1}. ${cleanDiagnosticMessage(d.message)}`);
    }
    spokenDiagnostics.set(key, spoken);
    if (fresh.length === 0) return;
    const speech = fresh.join('. ');
    log(`Diagnostics → ${speech}`);
    manager.postSpeech(speech);
  }, 400);

  context.subscriptions.push(
    vscode.languages.onDidChangeDiagnostics((event) => {
      if (!isSpatialCodeEnabled() || !isDiagnosticsEnabled()) return;
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      if (!event.uris.some((u) => u.toString() === editor.document.uri.toString())) {
        return;
      }
      void announceDiagnostics(editor.document.uri);
    })
  );

  // After a save, allow fixed errors to be re-announced if they return.
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      spokenDiagnostics.delete(doc.uri.toString());
    })
  );

  // ── 5.6 Live terminal output reading ────────────────────────────────
  // Speak what the user runs in the integrated terminal and read the
  // command's output aloud as it streams in (errors, build logs, etc.).
  // Uses the VS Code 1.125 shell-integration API: output streams via
  // execution.read(), and the exit code arrives on the end event.

  /** Active terminal runs we're reading aloud, keyed by shell execution. */
  const activeTerminalRuns = new Map<
    vscode.TerminalShellExecution,
    TerminalRunState
  >();

  context.subscriptions.push(
    vscode.window.onDidStartTerminalShellExecution((event) => {
      if (!isSpatialCodeEnabled() || !isReadTerminalOutput()) return;
      const manager = audioManager;
      if (!manager) return;
      const execution = event.execution;
      const rawCommand = execution.commandLine;
      // commandLine is a TerminalShellExecutionCommandLine object (with
      // .value) in the current API — older versions may give a raw string.
      const commandLine =
        typeof rawCommand === 'string' ? rawCommand : rawCommand?.value ?? '';
      if (commandLine) {
        log(`Terminal → running: ${commandLine}`);
        manager.postSpeech(`Running: ${commandLine}`);
      }
      const state: TerminalRunState = {
        outputBuffer: '',
        lastSpokenOutput: '',
        flushTimer: undefined,
      };
      activeTerminalRuns.set(execution, state);
      // Stream the command's output and speak it (throttled to once/sec).
      void (async () => {
        try {
          for await (const data of execution.read()) {
            if (!isSpatialCodeEnabled() || !isReadTerminalOutput()) continue;
            state.outputBuffer += `${state.outputBuffer ? ' ' : ''}${data}`;
            if (state.outputBuffer.length > 5000) {
              state.outputBuffer = state.outputBuffer.slice(-5000);
            }
            if (!state.flushTimer) {
              state.flushTimer = setTimeout(
                () => flushTerminalOutput(state, manager),
                1000
              );
            }
          }
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          log(`Terminal output stream ended: ${message}`);
        } finally {
          // Stream finished — speak any remaining tail and free the map
          // entry in case the end event somehow never fires.
          if (state.flushTimer) {
            clearTimeout(state.flushTimer);
            state.flushTimer = undefined;
          }
          flushTerminalOutput(state, manager);
          activeTerminalRuns.delete(execution);
        }
      })();
    })
  );

  context.subscriptions.push(
    vscode.window.onDidEndTerminalShellExecution((event) => {
      if (!isSpatialCodeEnabled() || !isReadTerminalOutput()) return;
      const manager = audioManager;
      if (!manager) return;
      // The read-stream's finally may have already flushed the tail and
      // removed the entry (ordering isn't guaranteed), so only gate the
      // tail-flush on finding the state — never the exit announcement.
      const state = activeTerminalRuns.get(event.execution);
      if (state) {
        activeTerminalRuns.delete(event.execution);
        if (state.flushTimer) {
          clearTimeout(state.flushTimer);
          state.flushTimer = undefined;
        }
        flushTerminalOutput(state, manager); // read the tail, then the result
      }
      const exit = event.exitCode;
      const result =
        exit === 0
          ? 'The command finished successfully.'
          : exit === undefined
            ? 'The command finished, but the exit code is unknown.'
            : `The command failed with exit code ${exit}.`;
      log(`Terminal exit → ${exit}`);
      manager.postSpeech(result);
    })
  );

  // ── 6. Configuration change tracking ────────────────────────────────

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('spatialCode')) {
        const enabled = isSpatialCodeEnabled();
        updateStatusBar(enabled);
        syncSpeechSettings();
      }
    })
  );

  // ── 7. Initialize the audio webview ─────────────────────────────────

  // Create the hidden webview panel that will handle audio DSP
  audioManager.createOrShow();

  // Push current speech settings to the webview. This MUST run after
  // createOrShow() — postControlMessage() silently drops messages while
  // the panel doesn't exist yet, so sending before would leave the
  // webview on browser defaults (wrong rate / fillers / volume) until
  // the user changes a setting.
  syncSpeechSettings();

  // If the user opens a supported file immediately, parse it
  const activeEditor = vscode.window.activeTextEditor;
  // Seed the announce guard so startup doesn't double-announce the file
  // that's already open (the one-time welcome covers it).
  lastAnnouncedUri = activeEditor?.document.uri.toString() ?? '';
  if (activeEditor && isSupportedLanguage(activeEditor.document.languageId)) {
    handleCursorMove(activeEditor);
  }

  // ── 8. Diagnostics: verify the WASM grammar files exist on disk ─────

  try {
    const wasmDir = path.join(context.extensionPath, 'dist', 'wasm');
    const files = fs.readdirSync(wasmDir).filter((f) => f.endsWith('.wasm'));
    log(`WASM directory: ${wasmDir}`);
    log(`WASM files found (${files.length}): ${files.join(', ') || 'NONE!'}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log(`WARNING: Could not read dist/wasm directory: ${message}`);
  }

  log('Activated successfully');
}

/**
 * Deactivate the extension.
 * Called by VS Code when the extension is deactivated.
 */
export function deactivate(): void {
  log('Deactivating...');

  if (statusBarItem) {
    statusBarItem.dispose();
    statusBarItem = undefined;
  }

  if (audioManager) {
    audioManager.dispose();
    audioManager = undefined;
  }

  if (astParser) {
    astParser.dispose();
    astParser = undefined;
  }

  log('Deactivated');
  outputChannel.dispose();
}

/**
 * Handle a cursor movement event.
 * Parses the document at the cursor position and sends an audio cue.
 */
async function onCursorMoved(editor: vscode.TextEditor): Promise<void> {
  if (!astParser || !audioManager) return;
  // Capture the narrowed refs: inside the async closure, TS can no longer
  // guarantee the module-level `let` variables are still defined.
  const parser = astParser;
  const manager = audioManager;

  // User is actively interacting — tell the webview to init/resume audio.
  // This is idempotent: if audio is already running, tryInitAudio() returns
  // immediately. But it overcomes browser autoplay policies that require a
  // user gesture to create/resume an AudioContext.
  manager.postControlMessage('init-audio');

  const document = editor.document;
  const cursorPosition = editor.selection.active;
  const languageId = document.languageId;

  log(`Cursor moved → line ${cursorPosition.line + 1}, col ${cursorPosition.character + 1}, lang ${languageId}`);

  // Capture the parse epoch BEFORE any await: if a newer cursor move starts
  // while this parse is in flight (the first grammar load is slow), any
  // result that resolves after a newer epoch is stale and must be dropped —
  // it must never overwrite the GPS state or post an outdated cue.
  const epoch = ++cursorEpoch;

  // Check if we need to initialize the parser for this language
  try {
    // Get the document text and parse at cursor, threaded with the
    // incremental-parse context so the parser reuses the previous tree.
    const text = document.getText();
    const result = await withDocParse(document, (ctx) =>
      parser.describeAtCursor(
        text,
        cursorPosition.line,
        cursorPosition.character,
        languageId,
        ctx
      )
    );

    // A newer cursor move arrived while this parse was in flight — drop the
    // stale result entirely (no GPS state change, no cue posted).
    if (epoch !== cursorEpoch) return;

    if (!result.success) {
      // Silently ignore parse errors for unsupported languages
      if (result.language === 'unknown') return;
      log(`Parse failed for ${result.language}: ${result.errorMessage ?? 'unknown error'}`);
      return;
    }

    const language = result.language;
    const scopeDepth = result.scopeDepth;

    // Determine if this is a scope change
    const scopeChanged =
      scopeDepth !== lastScopeDepth ||
      language !== lastLanguage ||
      cursorPosition.line !== lastLineNumber;

    // ── GPS narration: detect enter/leave transitions ────────────────
    // Compare the construct stack at the cursor with the previous one.
    // Same stack → quiet (only the depth tone). Changed stack → speak
    // "entering / leaving" announcements per the verbosity setting.
    const verbosity = getVerbosity();
    let narration: { narrate: boolean; text: string } = {
      narrate: false,
      text: result.speechText,
    };
    if (language === lastLanguage) {
      narration = buildNarration(
        lastConstructStack,
        result.constructStack,
        verbosity,
        scopeDepth
      );
    } else if (verbosity !== 'whisper') {
      // New file/language: welcome the user with where they landed.
      // Rich human sentences ("You are inside the function fetchData...").
      const announced = result.constructStack;
      if (announced.length > 0) {
        const details = announced.map((c) => c.detail).join(' and ');
        narration = {
          narrate: true,
          text: `You are inside ${details}.`,
        };
      }
    }
    lastConstructStack = result.constructStack;

    // ── Everywhere-narration: speak the statement under the cursor ────
    // The GPS block only narrates when the cursor crosses a construct
    // boundary. For every other move, describe the statement the cursor
    // is on ("Line 12. Declares data, set to the result of calling
    // fetch"), so clicking ANYWHERE in the file says something useful.
    // Gated on the statement's stable identity (nodeId) so re-clicking
    // the same statement stays quiet and rapid movement doesn't spam.
    if (
      !narration.narrate &&
      verbosity !== 'whisper' &&
      result.nodeId &&
      result.nodeId !== lastNodeId &&
      result.lineSpeech
    ) {
      narration = {
        narrate: true,
        text: `Line ${cursorPosition.line + 1}. ${result.lineSpeech}`,
      };
    }
    lastNodeId = result.nodeId;

    // Update cached values
    lastScopeDepth = scopeDepth;
    lastLanguage = language;
    lastLineNumber = cursorPosition.line;

    // Build and send the audio cue (with spoken description for narration)
    const cue: AudioCueMessage = {
      scopeDepth,
      language,
      nodeType: result.nodeType,
      scopeChanged,
      lineNumber: cursorPosition.line + 1, // Convert to 1-indexed for display
      constructLabel: result.constructLabel,
      constructName: result.constructName,
      constructFamily: result.constructFamily,
      speechText: narration.narrate ? narration.text : result.speechText,
      narrate: narration.narrate,
    };

    audioManager.postCue(cue);

    // If tone beeps are on but the webview's AudioContext is blocked by
    // browser autoplay policy, reveal the panel so the user can click
    // "Enable Audio". Narration (speech) works without this; only tones
    // need the AudioContext, so skip the prompt when tones are disabled.
    // Guarded so the toast+reveal happens at most once per session.
    if (
      getTonesEnabled() &&
      !audioManager.isAudioReady &&
      !audioPromptShown
    ) {
      audioPromptShown = true;
      audioManager.reveal();
      vscode.window.showInformationMessage(
        'SpatialCode: audio is blocked by your browser. Click "Enable Audio" in the SpatialCode Audio Engine panel to start hearing cues.',
        { modal: false }
      );
    }

    // Update the status bar indicator with current depth
    updateDepthIndicator(scopeDepth, language);
    log(`Depth ${scopeDepth} (${language}, node: ${result.nodeType}) → cue sent`);
  } catch (error) {
    // May be a first-load race OR a genuine failure — surface the message
    const message = error instanceof Error ? error.message : String(error);
    log(`Parse error: ${message}`);
  }
}

/**
 * Check if spatial code audio is enabled in VS Code settings.
 */
function isSpatialCodeEnabled(): boolean {
  const config = vscode.workspace.getConfiguration('spatialCode');
  return config.get<boolean>('enabled', true);
}

/**
 * Read the current verbosity setting ('whisper' | 'standard' | 'detailed').
 * Controls how chatty GPS narration is while the cursor moves.
 */
function getVerbosity(): Verbosity {
  const config = vscode.workspace.getConfiguration('spatialCode');
  const v = config.get<string>('verbosity', 'standard');
  return v === 'whisper' || v === 'detailed' ? v : 'standard';
}

/**
 * Whether tone beeps are enabled. Off by default — the design is
 * narration-first; beeps are an opt-in spatial layer.
 */
function getTonesEnabled(): boolean {
  const config = vscode.workspace.getConfiguration('spatialCode');
  return config.get<boolean>('tonesEnabled', false);
}

/**
 * Whether errors/warnings are spoken automatically as they appear.
 */
function isDiagnosticsEnabled(): boolean {
  const config = vscode.workspace.getConfiguration('spatialCode');
  return config.get<boolean>('diagnosticsEnabled', true);
}

/**
 * Whether integrated-terminal command output is read aloud.
 */
function isReadTerminalOutput(): boolean {
  const config = vscode.workspace.getConfiguration('spatialCode');
  return config.get<boolean>('readTerminalOutput', true);
}

/**
 * Whether a short notice is spoken when the active file's language isn't
 * supported (so silence on unsupported files is never mistaken for a
 * broken extension).
 */
function getAnnounceUnsupported(): boolean {
  const config = vscode.workspace.getConfiguration('spatialCode');
  return config.get<boolean>('announceUnsupported', true);
}

/**
 * Per-run state for a terminal command that is being read aloud.
 * One entry per shell execution, so concurrent commands don't mix output.
 */
interface TerminalRunState {
  outputBuffer: string;
  lastSpokenOutput: string;
  flushTimer: ReturnType<typeof setTimeout> | undefined;
}

/**
 * Flush buffered terminal output into speech. Throttled: a one-second
 * timer calls this, and identical repeats are skipped so progress spinners
 * and repeated build lines don't spam the listener.
 */
function flushTerminalOutput(
  state: TerminalRunState,
  manager: AudioWebviewManager
): void {
  // Clear the timer handle so new output can re-arm the throttle timer.
  state.flushTimer = undefined;
  const chunk = state.outputBuffer.trim();
  state.outputBuffer = '';
  if (!chunk || chunk === state.lastSpokenOutput) return;
  state.lastSpokenOutput = chunk;
  const cleaned = cleanTerminalOutput(chunk);
  if (cleaned) {
    log(`Terminal output → ${cleaned}`);
    manager.postSpeech(cleaned);
  }
}

/**
 * Push the speech-related settings to the webview so it can configure
 * the local speech synthesizer (rate + on/off).
 */
function syncSpeechSettings(): void {
  if (!audioManager) return;
  const config = vscode.workspace.getConfiguration('spatialCode');
  audioManager.postControlMessage(
    'set-speech-enabled',
    String(config.get<boolean>('speechEnabled', true))
  );
  audioManager.postControlMessage(
    'set-speech-rate',
    String(config.get<number>('speechRate', 1))
  );
  audioManager.postControlMessage(
    'set-speech-fillers',
    String(config.get<boolean>('speechFillers', false))
  );
  audioManager.postControlMessage(
    'set-speech-voice',
    config.get<string>('voiceName', '') ?? ''
  );
  audioManager.postControlMessage(
    'set-tones',
    String(config.get<boolean>('tonesEnabled', false))
  );
  // Tone synthesis parameters → webview DSP engine (volume, pitch mapping)
  audioManager.postControlMessage(
    'set-audio-config',
    JSON.stringify({
      volume: config.get<number>('volume', 0.5),
      baseFrequency: config.get<number>('baseFrequency', 880),
      frequencyDropPerLevel: config.get<number>('frequencyDropPerLevel', 150),
      cueDurationMs: config.get<number>('cueDurationMs', 150),
    })
  );
}

/**
 * Check if the given language ID is supported by SpatialCode.
 * Delegates to the shared SUPPORTED_LANGUAGE_IDS set in ast-parser.
 */
function isSupportedLanguage(languageId: string): boolean {
  return SUPPORTED_LANGUAGE_IDS.has(languageId);
}

/**
 * Build the "codebase tour" read script: one segment per supported file in
 * the workspace, each with its imports and structure outline — all plain
 * English. Gives a blind developer the lay of the whole project by ear.
 */
async function buildCodebaseTour(
  parser: AstParser
): Promise<ReadSegment[]> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return [];

  // Discover all source files in the workspace, excluding build noise.
  const include = '**/*.{js,mjs,cjs,ts,tsx,py,c,h,cpp,cc,cxx,hpp,go,rs,rb}';
  const exclude =
    '{**/node_modules/**,**/dist/**,**/out/**,**/.git/**,**/build/**,**/target/**,**/coverage/**,**/.vscode/**,**/test-fixtures/**}';
  let uris: vscode.Uri[] = [];
  try {
    // High cap so the "N more files" note stays honest on big repos.
    uris = await vscode.workspace.findFiles(include, exclude, 10000);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`Codebase tour: file scan failed: ${message}`);
    return [];
  }

  // Cap the tour so it stays listenable; sort for a stable reading order.
  const MAX_FILES = 30;
  const supported = uris.filter((uri) => {
    const ext = path.extname(uri.fsPath).toLowerCase();
    return EXT_TO_LANGUAGE[ext] !== undefined;
  });
  const files = supported.sort((a, b) => a.fsPath.localeCompare(b.fsPath)).slice(0, MAX_FILES);

  const segments: ReadSegment[] = [];
  for (const uri of files) {
    const ext = path.extname(uri.fsPath).toLowerCase();
    const languageId = EXT_TO_LANGUAGE[ext];
    if (!languageId) continue;
    // Normalize separators so TTS reads clean paths (no backslash soup).
    const relative = vscode.workspace
      .asRelativePath(uri)
      .replace(/\\/g, '/');
    let text = '';
    try {
      text = fs.readFileSync(uri.fsPath, 'utf-8');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`Codebase tour: could not read ${relative}: ${message}`);
      continue;
    }

    // One spoken segment per file: name + imports + structure outline.
    const imports = await parser.extractImports(text, languageId);
    const outline = await parser.getOutline(text, languageId);
    if (!outline.success) continue;

    const importWords =
      imports.length > 0 ? ` Imports ${imports.join(', ')}.` : '';
    segments.push({
      text: `File. ${relative}.${importWords} ${outline.speechText}`,
      depth: 0,
      boundary: 'enter',
    });
    segments.push({
      text: `End of file ${relative}.`,
      depth: 0,
      boundary: 'exit',
    });
  }

  // Be honest about scope: if we trimmed the list, say so, so the listener
  // knows this is a sample, not the whole project.
  if (supported.length > files.length && segments.length > 0) {
    segments.push({
      text: `End of tour. ${supported.length - files.length} more files were not included.`,
      depth: 0,
      boundary: 'exit',
    });
  }
  return segments;
}

/**
 * Update the status bar with the current scope depth indicator.
 */
function updateDepthIndicator(depth: number, language: string): void {
  if (!statusBarItem) return;

  // Create a visual depth indicator: ● for each level of depth
  const depthDots = '●'.repeat(Math.min(depth + 1, 5));
  const depthLabel = depth === 0 ? 'Top' : `Lv.${depth}`;

  // Use a consistent language icon; ast-parser exports a label for display
  const langIcon = language === 'python'
    ? '$(symbol-parameter)'
    : language === 'javascript' || language === 'typescript' || language === 'tsx'
      ? '$(symbol-misc)'
      : '$(symbol-structure)';
  statusBarItem.text = `${langIcon} SpatialCode ${depthDots} ${depthLabel} · ${speechStateLabel()}`;
  statusBarItem.tooltip =
    `Scope Depth: ${depth} | Language: ${language}\n` +
    `Speech: ${speechStateLabel()}\n` +
    `Deeper scopes → right pan, lower pitch, further away (3D HRTF)`;
}

/** Compact speech-state label for the status bar: "1.2x · David" or "muted". */
function speechStateLabel(): string {
  const config = vscode.workspace.getConfiguration('spatialCode');
  const speechOn = config.get<boolean>('speechEnabled', true);
  if (!speechOn) return 'muted';
  const rate = config.get<number>('speechRate', 1);
  const voice = config.get<string>('voiceName', '');
  const voiceShort = voice ? ` · ${voice.split(' - ')[0].split(' (')[0]}` : '';
  return `${rate}x${voiceShort}`;
}

/**
 * Update the status bar enabled/disabled state.
 */
function updateStatusBar(enabled: boolean): void {
  if (!statusBarItem) return;

  if (enabled) {
    statusBarItem.text = `$(symbol-namespace) SpatialCode · ${speechStateLabel()}`;
    statusBarItem.tooltip =
      'SpatialCode - 3D Spatial Audio for Code\n' +
      `Speech: ${speechStateLabel()}\n` +
      'Click to toggle';
    statusBarItem.backgroundColor = undefined;
  } else {
    statusBarItem.text = '$(symbol-namespace) SpatialCode [Disabled]';
    statusBarItem.tooltip = 'SpatialCode audio is disabled\nClick to toggle';
    statusBarItem.backgroundColor = new vscode.ThemeColor(
      'statusBarItem.warningBackground'
    );
  }
}

/**
 * Speak a compact orientation for the file now open in the active editor:
 * name, imports, and a short structure summary. Gives a blind developer
 * their bearings the moment they switch files.
 */
async function announceActiveFile(
  editor: vscode.TextEditor,
  manager: AudioWebviewManager,
  parser: AstParser
): Promise<void> {
  try {
    const doc = editor.document;
    const text = doc.getText();
    const languageId = doc.languageId;
    const base = path.basename(doc.uri.fsPath);
    // Both parses share one ParseContext so the second reuses the first
    // call's cached tree.
    const imports = await withDocParse(doc, (ctx) =>
      parser.extractImports(text, languageId, ctx)
    );
    const outline = await withDocParse(doc, (ctx) =>
      parser.getOutline(text, languageId, ctx)
    );
    const importWords =
      imports.length > 0 ? ` It imports ${imports.join(', ')}.` : '';
    let structure = 'No definitions found in this file.';
    if (outline.success && outline.entries.length > 0) {
      const first = outline.entries
        .slice(0, 3)
        .map((e) => `${e.label} ${e.name || 'unnamed'} on line ${e.line}`)
        .join('. ');
      const rest =
        outline.entries.length > 3
          ? `. And ${outline.entries.length - 3} more definitions.`
          : '';
      structure = `${outline.entries.length} definition${outline.entries.length === 1 ? '' : 's'} in this file. ${first}${rest}`;
    }
    const speech = `File ${base}.${importWords} ${structure}`;
    log(`Active file → ${speech}`);
    manager.postSpeech(speech);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`Active file announcement failed: ${message}`);
  }
}

/**
 * One-time spoken welcome, delivered only once the webview has confirmed
 * it is listening (via the 'audio-ready' callback) so nothing is lost to
 * the load-time race. Keeps it to the three most useful starting points.
 */
function maybeSpeakWelcome(): void {
  if (welcomeSpoken) return;
  const manager = audioManager;
  const editor = vscode.window.activeTextEditor;
  if (!manager || !editor) return;
  if (!isSupportedLanguage(editor.document.languageId)) return;
  // Only consume the one-time welcome when it's actually delivered — if
  // VS Code started with no supported file open, don't burn it; fire it
  // when the user first opens a supported file.
  welcomeSpoken = true;
  const speech =
    'SpatialCode is ready. Ctrl alt T tours this file. ' +
    'Ctrl alt O speaks the file outline. Ctrl alt W tells you where you are. ' +
    'Ctrl alt H for help with all commands.';
  log(`Welcome → ${speech}`);
  manager.postSpeech(speech);
}
