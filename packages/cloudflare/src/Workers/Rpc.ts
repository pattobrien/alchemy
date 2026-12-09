import {
  makeRpcStub as makeWorkerdRpcStub,
  type RpcStubOptions,
} from "alchemy/Workers/Workerd/RpcStub";
import { isPlaceholderReset } from "./Placeholder.ts";

// The transport-agnostic RPC wire protocol (envelopes, error types, stream
// encode/decode, `asEffectOrStream`, and the plain-`fetch` client/server) now
// lives in `src/Rpc.ts` so non-Cloudflare runtimes (e.g. Containers) can reuse
// it. Re-export it here so existing `Cloudflare.*` consumers keep working.
export {
  ErrorTag,
  RPC_PATH_PREFIX,
  RPC_STREAM_HEADER,
  RPC_STREAM_MEMBER_HEADER,
  type Rpc,
  RpcCallError,
  RpcDecodeError,
  type RpcDefect,
  type RpcErrorClass,
  type RpcErrorEnvelope,
  RpcRemoteStreamError,
  type RpcStreamEnvelope,
  type RpcStreamErrorMarker,
  type StreamEncoding,
  StreamErrorTag,
  StreamTag,
  answerFramed,
  answerRpc,
  asEffectOrStream,
  decodeFramedRequest,
  decodeFramedResponse,
  decodeRpcArgs,
  decodeRpcByteStream,
  decodeRpcJson,
  decodeRpcRequest,
  decodeRpcResponse,
  decodeRpcResponseStream,
  decodeRpcResult,
  decodeRpcValue,
  encodeRpcArgs,
  encodeRpcError,
  encodeRpcJson,
  encodeRpcResponseStream,
  framedRequestBody,
  fromRpcReadableStream,
  fromRpcStreamEnvelope,
  isRpcDefect,
  isRpcErrorEnvelope,
  isRpcStreamEnvelope,
  isRpcStreamErrorMarker,
  makeFetchRpcStub,
  makeRpcErrorReviver,
  reviveRpcStubErrors,
  rpcMethodOf,
  rpcRequestBody,
  serveRpc,
  toRpcStream,
} from "alchemy/Rpc";

/**
 * Wrap a Cloudflare service-binding stub (or an `Effect` that resolves
 * to one) into an Effect-typed RPC client. A call answered by the
 * placeholder script a deploy starts objects on is tried again, on a new
 * stub when `renew` gives one.
 */
export const makeRpcStub = <Shape>(
  stubSource: unknown,
  options?: Omit<RpcStubOptions, "stale">,
): Shape => makeWorkerdRpcStub<Shape>(stubSource, { ...options, stale: isPlaceholderReset });

export { bindEffectRpc } from "alchemy/Workers/EffectRpc";
