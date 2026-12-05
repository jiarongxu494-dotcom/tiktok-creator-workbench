import { objectValue } from './creator-embed';

function providerMessage(value: unknown, depth: number = 0): string {
  if (typeof value === 'string') return value;
  if (depth > 5) return '服务商拒绝了请求';
  const item: Record<string, unknown> = objectValue(value);
  return providerMessage(item.message || item.error || item.msg || '服务商拒绝了请求', depth + 1);
}

function checkError(value: Record<string, unknown>): void {
  if (value.error || value.type === 'error') {
    throw new Error('AI 服务商：' + providerMessage(value.error || value));
  }
  if (value.code !== undefined && !['0', '200'].includes(String(value.code)) && value.msg) {
    throw new Error('AI 服务商：' + providerMessage(value.msg));
  }
  if (['incomplete', 'failed', 'cancelled'].includes(String(value.status))) {
    const details: Record<string, unknown> = objectValue(value.incomplete_details);
    throw new Error(details.reason === 'max_output_tokens' ?
      'AI 回答达到输出上限，请调整模型输出额度后重试' : 'AI 服务商未完成回答，请稍后重试');
  }
}

function responseText(value: Record<string, unknown>): string {
  if (typeof value.output_text === 'string') return value.output_text;
  if (!Array.isArray(value.output)) return '';
  return value.output.flatMap((item: unknown) => {
    const content: unknown = objectValue(item).content;
    return Array.isArray(content) ? content : [];
  }).map(objectValue).filter((part: Record<string, unknown>) => part.type === 'output_text')
    .map((part: Record<string, unknown>) => typeof part.text === 'string' ? part.text : '').join('');
}

function directText(value: Record<string, unknown>, responses: boolean): string {
  checkError(value);
  if (responses) {
    // Compatible APIs sometimes omit the optional status on a complete JSON body.
    if (value.status !== undefined && value.status !== 'completed') return '';
    return responseText(value);
  }
  const choices: unknown[] = Array.isArray(value.choices) ? value.choices : [];
  const choice: Record<string, unknown> = objectValue(choices[0]);
  if (choice.finish_reason !== 'stop') return '';
  const content: unknown = objectValue(choice.message).content;
  return typeof content === 'string' ? content : '';
}

export function parseCreatorModelReply(raw: string, responses: boolean): unknown {
  const text: string = raw.replace(/^\uFEFF/u, '').trim();
  let decoded: unknown;
  try { decoded = JSON.parse(text); } catch { /* Responses-compatible gateways may return SSE even with stream:false. */ }
  let output: string = '';
  if (decoded !== undefined) {
    output = directText(objectValue(decoded), responses);
  } else {
    if (!/^(?:event|data|:)/mu.test(text)) {
      throw new Error('AI 接口未返回 JSON 或事件流，请核对 API 地址；服务商可能返回了网页');
    }
    let completed: boolean = false;
    let chatText: string = '';
    for (const block of text.replace(/\r\n?/gu, '\n').split(/\n\s*\n/u)) {
      const lines: string[] = block.split('\n');
      const payload: string = lines.filter((line: string) => line.startsWith('data:'))
        .map((line: string) => line.slice(5).trimStart()).join('\n').trim();
      if (!payload || payload === '[DONE]') continue;
      let value: Record<string, unknown>;
      try { value = objectValue(JSON.parse(payload)); }
      catch { throw new Error('AI 事件流内容不完整，请重试；未将半截回答保存为结论'); }
      checkError(value);
      const event: string = String(value.type || lines.find((line: string) => line.startsWith('event:'))?.slice(6).trim() || '');
      const candidate: Record<string, unknown> = value.response ? objectValue(value.response) : value;
      checkError(candidate);
      if (event === 'error' || event === 'response.failed' || event === 'response.incomplete') {
        throw new Error('AI 服务商未完成回答，请稍后重试');
      }
      if (responses) {
        if (candidate.status === 'completed' || event === 'response.completed') {
          output = responseText(candidate);
          completed = true;
        }
      } else {
        const choices: unknown[] = Array.isArray(value.choices) ? value.choices : [];
        const choice: Record<string, unknown> = objectValue(choices[0]);
        const delta: unknown = objectValue(choice.delta).content;
        const message: unknown = objectValue(choice.message).content;
        if (typeof delta === 'string') chatText += delta;
        if (typeof message === 'string') chatText = message;
        if (choice.finish_reason) {
          if (choice.finish_reason !== 'stop') throw new Error('AI 回答提前结束，请核对模型输出额度后重试');
          completed = true;
          output = chatText;
        }
      }
    }
    if (!completed) throw new Error('AI 事件流缺少完成标记，请稍后重试；未将半截回答保存为结论');
  }
  if (!output) throw new Error('AI 未返回完整回答，请检查接口类型和模型支持');
  try { return JSON.parse(output.trim().replace(/^```(?:json)?\s*|\s*```$/gu, '')); }
  catch { throw new Error('模型未返回有效 JSON，请使用支持结构化输出的模型'); }
}
