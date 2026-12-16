const types =
  'Error AggregateError EvalError RangeError ReferenceError SyntaxError TypeError URIError DOMException AbortError TimeoutError AnthropicBadRequest ApiError BrowserActionError BrowserConnectionError BrowserLockedError ChannelMediaFailure ChannelSetupFailure ConnectionError ContextLimitError DaemonCommandError DaemonTransportError DiscoveredConnectionError DiscoveredSignInRequired ElevenLabsConnectionError IntegrationCatalogAccessDenied IntegrationCatalogFailure IntegrationConnectionError IntegrationError IntegrationInboxCursorExpired IntegrationInboxTransientError IntegrationPermissionError MessagingAttachmentError MessagingConnectionError ModelAuthError ModelRequestError ModelServiceError ModelWorkspaceSelectionError ObjectStoreConflict ObservationCursorExpired PasswordManagerError PaymentError RuntimeTimeLimitError SpeechProviderError SpeechSetupError TokenRejected TranscriptionLengthError VaultError VaultUseError WhatsAppUploadError WorkspaceCommandError'.split(
    ' ',
  );

const functionPattern = /^[\w$.<>#]{1,80}$/;
const filePattern =
  /^(?:(?:src|assets)(?:\/[\w-][\w.-]*)+|node_modules\/(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*)$/;

type Frame = {
  platform: 'custom';
  lang: 'javascript';
  function: string;
  filename: string;
  lineno?: number;
  colno?: number;
  in_app: boolean;
  resolved: boolean;
};

type Item = {
  type: string;
  value: string;
  mechanism: { handled: true; synthetic: false };
  stacktrace: { type: 'raw'; frames: Frame[] };
};

export type ExceptionProperties = {
  $exception_list: Item[];
  $exception_fingerprint: string;
  $exception_level: 'error' | 'warning';
  error_code?: string;
  http_status?: number;
};

const builtIn = types.slice(0, 9);
const codePattern = /^(?:[A-Za-z][A-Za-z0-9_]{2,39}|[0-9A-Z]{5})$/;
const status = (value: unknown) =>
  Number.isInteger(value) && Number(value) >= 100 && Number(value) <= 599;

function fields(value: unknown, required: string[], optional: string[] = []) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return;
  const keys = Object.keys(value);
  if (
    required.some((key) => !keys.includes(key)) ||
    keys.some((key) => !required.includes(key) && !optional.includes(key))
  )
    return;
  return value as Record<string, unknown>;
}

const position = (value: unknown) =>
  value === undefined ||
  (Number.isInteger(value) && Number(value) > 0 && Number(value) <= 9_999_999);

function validFrame(value: unknown) {
  const frame = fields(
    value,
    ['platform', 'lang', 'function', 'filename', 'in_app', 'resolved'],
    ['lineno', 'colno'],
  );
  return Boolean(
    frame &&
    frame.platform === 'custom' &&
    frame.lang === 'javascript' &&
    typeof frame.function === 'string' &&
    functionPattern.test(frame.function) &&
    typeof frame.filename === 'string' &&
    frame.filename.length <= 200 &&
    filePattern.test(frame.filename) &&
    position(frame.lineno) &&
    position(frame.colno) &&
    typeof frame.in_app === 'boolean' &&
    typeof frame.resolved === 'boolean',
  );
}

function validItem(value: unknown, codes: readonly string[] | RegExp) {
  const item = fields(value, ['type', 'value', 'mechanism', 'stacktrace']);
  const mechanism = fields(item?.mechanism, ['handled', 'synthetic']);
  const stacktrace = fields(item?.stacktrace, ['type', 'frames']);
  return Boolean(
    item &&
    mechanism &&
    stacktrace &&
    typeof item.type === 'string' &&
    types.includes(item.type) &&
    typeof item.value === 'string' &&
    (Array.isArray(codes) ? codes.includes(item.value) : (codes as RegExp).test(item.value)) &&
    mechanism.handled === true &&
    mechanism.synthetic === false &&
    stacktrace.type === 'raw' &&
    Array.isArray(stacktrace.frames) &&
    stacktrace.frames.length <= 20 &&
    stacktrace.frames.every(validFrame),
  );
}

// No zod here: the app loads this file only when a failure happens.
export function validException(
  value: unknown,
  codes: readonly string[] | RegExp,
): value is ExceptionProperties {
  const properties = fields(
    value,
    ['$exception_list', '$exception_fingerprint', '$exception_level'],
    ['error_code', 'http_status'],
  );
  const list = properties?.$exception_list;
  return Boolean(
    properties &&
    Array.isArray(list) &&
    list.length >= 1 &&
    list.length <= 4 &&
    list.every((item) => validItem(item, codes)) &&
    typeof properties.$exception_fingerprint === 'string' &&
    /^[0-9a-f]{16}$/.test(properties.$exception_fingerprint) &&
    (properties.$exception_level === 'error' || properties.$exception_level === 'warning') &&
    (properties.error_code === undefined ||
      (typeof properties.error_code === 'string' && codePattern.test(properties.error_code))) &&
    (properties.http_status === undefined || status(properties.http_status)),
  );
}

const stackLine = /^\s*(?:at (?:(.+?) \()?|(.*?)@)?(.+?):(\d+):(\d+)\)?$/;
const functionName = /^(?:async )?(?:new )?([\w$.<>#]{1,80})(?: \[as .+\])?$/;
const packageName = /.*(?:^|\/)node_modules\/((?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*)\//;

function location(value: string) {
  const text = value.replaceAll('\\', '/');
  if (!text.startsWith('file://')) return text;
  try {
    return decodeURI(text.slice(7)).replace(/^\/(?=[A-Za-z]:)/, '');
  } catch {
    return '';
  }
}

function stackFrames(stack: unknown, root: string) {
  const base = location(root);
  const frames: Frame[] = [];
  if (typeof stack !== 'string' || !base) return frames;
  for (const line of stack.split('\n')) {
    const match = stackLine.exec(line);
    if (!match || frames.length === 20) continue;
    const path = location(match[3]);
    if (!path.startsWith(base)) continue;
    const file = path.slice(base.length).replace(/[?#].*$/, '');
    const external = packageName.exec(file)?.[1];
    if (external) {
      const filename = `node_modules/${external}`;
      if (frames[0]?.filename !== filename)
        frames.unshift({
          platform: 'custom',
          lang: 'javascript',
          function: '<external>',
          filename,
          in_app: false,
          resolved: false,
        });
    } else if (/^(?:src|assets)(?:\/[\w-][\w.-]*)+$/.test(file))
      frames.unshift({
        platform: 'custom',
        lang: 'javascript',
        function: functionName.exec(match[1] ?? match[2] ?? '')?.[1] ?? '<anonymous>',
        filename: file,
        lineno: Number(match[4]),
        colno: Number(match[5]),
        in_app: true,
        resolved: file.startsWith('src/'),
      });
  }
  return frames;
}

function fingerprint(text: string) {
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < text.length; index++)
    hash = BigInt.asUintN(64, (hash ^ BigInt(text.charCodeAt(index))) * 0x100000001b3n);
  return hash.toString(16).padStart(16, '0');
}

function describe(error: unknown, root: string) {
  let type = 'Error';
  let frames: Frame[] = [];
  try {
    const { name, constructor, stack } = (error ?? {}) as Partial<Error>;
    type =
      [name, constructor?.name].find((value) => value !== 'Error' && types.includes(value!)) ??
      type;
    frames = stackFrames(stack, root);
  } catch {}
  return { type, frames };
}

export function boundedException(error: unknown, code: string, root: string): ExceptionProperties {
  const chain = [describe(error, root)];
  let detail: Pick<ExceptionProperties, 'error_code' | 'http_status'> = {};
  try {
    const source = (error ?? {}) as Record<string, unknown>;
    const http = [source.status, source.statusCode].find(status);
    detail = {
      ...(typeof source.code === 'string' && codePattern.test(source.code)
        ? { error_code: source.code }
        : {}),
      ...(http !== undefined ? { http_status: Number(http) } : {}),
    };
    let cause = source.cause;
    while (chain.length < 4 && typeof cause === 'object' && cause !== null) {
      chain.push(describe(cause, root));
      cause = (cause as Record<string, unknown>).cause;
    }
  } catch {}
  const top = (chain.find((item) => item.frames.some((frame) => frame.in_app)) ?? chain[0]).frames
    .filter((item) => item.in_app)
    .slice(-3);
  return {
    $exception_list: chain.map(({ type, frames }) => ({
      type,
      value: code,
      mechanism: { handled: true, synthetic: false },
      stacktrace: { type: 'raw', frames },
    })),
    $exception_fingerprint: fingerprint(
      [
        ...chain.map((item) => item.type),
        code,
        ...top.map((item) => `${item.filename}:${item.function}`),
      ].join('\n'),
    ),
    // Nod's own error classes are failures it planned for.
    $exception_level: chain.every((item) => builtIn.includes(item.type)) ? 'error' : 'warning',
    ...detail,
  };
}
