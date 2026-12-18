import {sameStudioOrigin} from '@/lib/studio-origin';
import {authorizeApiRequest} from '@/lib/studio-auth-request';
import { answerStudioQuestion, normalizeChatHistory } from './agent';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;
const MAX_CHAT_BYTES = 256 * 1024;
const reply = (error: string, status: number) => Response.json({error}, {status, headers: {'Cache-Control':'no-store'}});

export async function POST(request: Request) {
  const denied=await authorizeApiRequest(request,true);if(denied)return denied;
  if (!sameStudioOrigin(request)) return reply('Open Studio Chat in Studio Ops.',403);
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return reply('Send a JSON request.',415);
  if (Number(request.headers.get('content-length') ?? 0) > MAX_CHAT_BYTES) return reply('The chat request is too large.',413);
  let body: unknown;
  try {
    if (!request.body) return reply('Enter a question.',400);
    const reader=request.body.getReader();
    const chunks: Uint8Array[]=[];
    let size=0;
    for (;;) {
      const chunk=await reader.read();
      if(chunk.done)break;
      size+=chunk.value.byteLength;
      if(size>MAX_CHAT_BYTES) {
        await reader.cancel();
        return reply('The chat request is too large.',413);
      }
      chunks.push(chunk.value);
    }
    body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return reply('Invalid chat request.',400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return reply('Invalid chat request.',400);
  const input=body as {question?:unknown;history?:unknown};
  const question=typeof input.question==='string' ? input.question.trim() : '';
  if (!question || question.length > 4000) return reply('Enter a question of up to 4,000 characters.',400);
  try {
    const answer=await answerStudioQuestion(question,normalizeChatHistory(input.history));
    return Response.json({type:'answer',...answer},{headers:{'Cache-Control':'no-store'}});
  } catch {
    console.error('Studio Chat investigation failed');
    return reply('Studio Chat could not finish that check. Try again or ask a more specific question.',502);
  }
}
