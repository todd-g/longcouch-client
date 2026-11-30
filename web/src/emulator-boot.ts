import { coreFiles } from './core-files.ts';

type Phase =
  | 'core-preparation'
  | 'loader-script'
  | 'emulator-assets'
  | 'localization'
  | 'emulator-constructor'
  | 'start-button'
  | 'core-report'
  | 'core-cache'
  | 'core-download'
  | 'core-decompression'
  | 'runtime-script'
  | 'wasm-initialization'
  | 'game-files'
  | 'game-start'
  | 'call-main'
  | 'call-main-returned'
  | 'resume-main-loop'
  | 'resume-main-loop-returned'
  | 'emulator-started';

type DownloadStatus = 'pending' | 'loaded' | 'failed';
type CoreSetup = 'ready' | 'timed-out' | 'failed';
type BootSnapshot = {
  phase: Phase;
  elapsed_ms: number;
  phase_ms: Partial<Record<Phase, number>>;
  core: 'mupen64plus_next' | 'parallel_n64' | undefined;
  core_source: 'cache' | 'site' | 'cdn' | undefined;
  core_report: DownloadStatus | undefined;
  core_setup: CoreSetup | undefined;
  archive: DownloadStatus | undefined;
  unpacker: DownloadStatus | undefined;
  progress_pct: number | undefined;
  webgl2: boolean | undefined;
  touch_points: number;
  cross_origin_isolated: boolean;
  main_error: string | undefined;
  start_error: string | undefined;
  heap_mib: number | undefined;
  core_audio: readonly { state: AudioContextState; time_ms: number }[] | undefined;
  frames: number | undefined;
  visibility: DocumentVisibilityState;
};

type EmulatorConfig = { system: string };
type DownloadTarget = string | Blob | Uint8Array | ArrayBuffer;
type DownloadProgress = ((progress: string) => void) | null;
type DownloadOptions = { method: string; responseType?: XMLHttpRequestResponseType };
type DownloadResult = -1 | { headers: Record<string, string | null> };
type CoreFile = Uint8Array;
type ExtractFile = (name: string, bytes: CoreFile) => void;
type RuntimeModule = {
  callMain(args: string[]): void;
  resumeMainLoop(): void;
  _get_current_frame_count?: () => number;
  HEAPU8?: Uint8Array;
  AL?: { contexts?: Record<number, { audioCtx?: AudioContext }> };
  FS?: {
    readFile(path: string, options: { encoding: 'utf8' }): string;
    writeFile(path: string, data: string): void;
  };
};

type Emulator = {
  textElem?: HTMLElement;
  supportsWebgl2?: boolean;
  started?: boolean;
  Module?: RuntimeModule;
  downloadGameCore(): void;
  downloadFile(
    file: DownloadTarget,
    progress: DownloadProgress,
    absolute: boolean,
    options: DownloadOptions,
  ): Promise<DownloadResult>;
  checkCompression(bytes: CoreFile, label: string, extract?: ExtractFile): Promise<Record<string, CoreFile>>;
  initGameCore(script: CoreFile, wasm: CoreFile, worker?: CoreFile): void;
  initModule(wasm: CoreFile, worker?: CoreFile): void;
  downloadFiles(): void;
  startGame(): void;
  startGameError(message: string): void;
};

type EmulatorConstructor = new (player: string, config: EmulatorConfig) => Emulator;
type FailureReporter = (message: string, meta: BootSnapshot) => void;
type BootProbe = { checkpoint: (phase: Phase, meta: BootSnapshot) => void; disableAudio?: boolean };
function errorSummary(error: Error) {
  return `${error.name}: ${error.message}`
    .replace(/(?:blob:|https?:|file:)\S+/g, '[URL]')
    .replace(/[^\s"']+\.(?:z64|n64|v64|srm|zip)\b/gi, '[game file]')
    .slice(0, 240);
}
const progressPercent = (text: string) => {
  const percent = /(?:^| )([0-9]{1,3})%$/.exec(text);
  return percent ? Number(percent[1]) : undefined;
};

export function createEmulatorBootTrace(report: FailureReporter, probe?: BootProbe) {
  const began = performance.now();
  const timings: Partial<Record<Phase, number>> = { 'core-preparation': 0 };
  let phase: Phase = 'core-preparation';
  let emulator: Emulator | undefined;
  let core: BootSnapshot['core'];
  let coreSource: BootSnapshot['core_source'];
  let coreReport: DownloadStatus | undefined;
  let archive: DownloadStatus | undefined;
  let unpacker: DownloadStatus | undefined;
  let progress: number | undefined;
  let coreSetup: CoreSetup | undefined;
  let mainError: string | undefined;
  let startError: string | undefined;

  const frameCount = (module: RuntimeModule | undefined) => {
    try {
      return module?._get_current_frame_count?.();
    } catch {
      return undefined;
    }
  };

  const elapsed = () => Math.round(performance.now() - began);
  const enter = (next: Phase) => {
    phase = next;
    timings[next] = elapsed();
  };

  const snapshot = (instance = emulator): BootSnapshot => ({
    phase,
    elapsed_ms: elapsed(),
    phase_ms: { ...timings },
    core,
    core_source: coreSource,
    core_setup: coreSetup,
    core_report: coreReport,
    archive,
    unpacker,
    progress_pct: phase === 'core-decompression' ? progressPercent(instance?.textElem?.textContent ?? '') : progress,
    webgl2: instance?.supportsWebgl2,
    touch_points: navigator.maxTouchPoints,
    cross_origin_isolated: globalThis.crossOriginIsolated,
    main_error: mainError,
    start_error: startError,
    heap_mib: probe && instance?.Module?.HEAPU8 ? Math.round(instance.Module.HEAPU8.byteLength / 1048576) : undefined,
    visibility: document.visibilityState,
    frames: frameCount(instance?.Module),
    core_audio:
      probe &&
      Object.values(instance?.Module?.AL?.contexts ?? {})
        .slice(0, 4)
        .flatMap((context) => {
          const audioCtx = context?.audioCtx;
          return audioCtx ? [{ state: audioCtx.state, time_ms: Math.round(audioCtx.currentTime * 1000) }] : [];
        }),
  });

  const checkpoint = (next: Phase, instance: Emulator) => {
    enter(next);
    probe?.checkpoint(next, snapshot(instance));
  };

  const create = (Base: EmulatorConstructor, player: string, config: EmulatorConfig) => {
    // Auto-start can call downloadGameCore during construction. Observe those
    // calls on a per-boot subclass without patching the vendor prototype.
    class ObservedEmulator extends Base {
      override downloadGameCore() {
        enter('core-report');
        super.downloadGameCore();
      }

      override downloadFile(
        file: DownloadTarget,
        onProgress: DownloadProgress,
        absolute: boolean,
        options: DownloadOptions,
      ) {
        const path = typeof file === 'string' ? file : '';
        const isReport = phase === 'core-report' && path.startsWith('cores/reports/');
        const isArchive =
          (phase === 'core-cache' || phase === 'core-download') && /(?:^|\/)cores\/[^/]+-wasm\.data$/.test(path);
        const isUnpacker = phase === 'core-decompression' && path.startsWith('compression/');
        let onDownloadProgress = onProgress;
        if (isReport) {
          const requested = /^cores\/reports\/(mupen64plus_next|parallel_n64)\.json$/.exec(path)?.[1];
          if (requested === 'mupen64plus_next' || requested === 'parallel_n64') core = requested;
          coreReport = 'pending';
        }
        if (isArchive) {
          enter('core-download');
          coreSource = absolute ? 'cdn' : 'site';
          archive = 'pending';
          progress = undefined;
          if (onProgress) {
            onDownloadProgress = (text) => {
              progress = progressPercent(text);
              onProgress(text);
            };
          }
        }
        if (isUnpacker) unpacker = 'pending';
        const response = super.downloadFile(file, onDownloadProgress, absolute, options);
        if (isReport || isArchive || isUnpacker) {
          const record = (result: DownloadResult) => {
            const status = result === -1 ? 'failed' : 'loaded';
            if (isReport) {
              coreReport = status;
              enter('core-cache');
            }
            if (isArchive) archive = status;
            if (isUnpacker) unpacker = status;
          };
          void response.then(record, () => record(-1));
        }
        return response;
      }

      override checkCompression(bytes: CoreFile, label: string, extract?: ExtractFile) {
        // This method also unpacks ROMs after the module is initialized.
        if (phase === 'core-cache' || phase === 'core-download') {
          coreSource ??= 'cache';
          enter('core-decompression');
          if (this.textElem) this.textElem.textContent = label;
          return coreFiles(bytes, () => super.checkCompression(bytes, label, extract));
        }
        return super.checkCompression(bytes, label, extract);
      }

      override initGameCore(script: CoreFile, wasm: CoreFile, worker?: CoreFile) {
        enter('runtime-script');
        super.initGameCore(script, wasm, worker);
      }

      override initModule(wasm: CoreFile, worker?: CoreFile) {
        enter('wasm-initialization');
        super.initModule(wasm, worker);
      }

      override downloadFiles() {
        enter('game-files');
        super.downloadFiles();
      }

      override startGame() {
        enter('game-start');
        const module = this.Module;
        if (!module) {
          super.startGame();
          return;
        }
        const callMain = module.callMain;
        const resumeMainLoop = module.resumeMainLoop;
        const warn = console.warn;
        if (probe) {
          // EmulatorJS catches this exception and otherwise exposes only the
          // generic localized "Failed to start game" to startGameError.
          console.warn = (message, error, ...rest) => {
            if (message === 'Failed to start game' && error instanceof Error) startError = errorSummary(error);
            warn.call(console, message, error, ...rest);
          };
        }
        module.callMain = (args) => {
          checkpoint('call-main', this);
          try {
            callMain.call(module, args);
          } catch (error) {
            mainError = error instanceof Error ? (probe ? errorSummary(error) : error.name.slice(0, 40)) : 'unknown';
            throw error;
          }
          checkpoint('call-main-returned', this);
        };
        module.resumeMainLoop = () => {
          checkpoint('resume-main-loop', this);
          resumeMainLoop.call(module);
          enter('resume-main-loop-returned');
        };
        try {
          if (probe?.disableAudio && module.FS) {
            // The lab's single emulator reads this file once as RetroArch starts.
            const path = '/home/web_user/.config/retroarch/retroarch.cfg';
            const config = module.FS.readFile(path, { encoding: 'utf8' });
            module.FS.writeFile(path, config + '\naudio_enable = "false"\naudio_driver = "null"\n');
          }
          super.startGame();
          if (this.started) checkpoint('emulator-started', this);
        } finally {
          if (probe) console.warn = warn;
          module.callMain = callMain;
          module.resumeMainLoop = resumeMainLoop;
        }
      }

      override startGameError(message: string) {
        if (phase !== 'emulator-started') report('EmulatorJS could not start', snapshot(this));
        super.startGameError(message);
      }
    }
    enter('emulator-constructor');
    emulator = new ObservedEmulator(player, config);
    if (phase === 'emulator-constructor') enter('start-button');
    return emulator;
  };

  return {
    enter,
    snapshot,
    create,
    setCoreSetup(outcome: CoreSetup) {
      coreSetup = outcome;
    },
  };
}

let active: { matchId: string; trace: ReturnType<typeof createEmulatorBootTrace> } | undefined;
export const emulatorBoot = {
  begin(matchId: string, report: FailureReporter, probe?: BootProbe) {
    const trace = createEmulatorBootTrace(report, probe);
    active = { matchId, trace };
    return trace;
  },
  forMatch: (matchId: string | null | undefined) => (active?.matchId === matchId ? active?.trace : undefined),
};
