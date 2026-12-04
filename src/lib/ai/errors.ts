export class AiError extends Error {
  constructor(message: string, public code: 'not_configured' | 'quota' | 'invalid' | 'upstream' | 'limit') { super(message); }
}
