/**
 * Requests as Chrome 158 on Android (and curl 8.5) sent them, byte for byte.
 * Keyed ones carry `Bearer spike-key`. Edit none: the browser heads are the
 * point.
 */
export const CAPTURED_KEY = 'spike-key';

export const CURL_MODELS =
  'GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:18090\r\nUser-Agent: curl/8.5.0\r\nAccept: */*\r\n\r\n';

export const KEYED_MODELS_PREFLIGHT =
  'OPTIONS /v1/models HTTP/1.1\r\nHost: localhost:18090\r\nConnection: keep-alive\r\nAccept: */*\r\nAccess-Control-Request-Method: GET\r\nAccess-Control-Request-Headers: authorization\r\nOrigin: https://example.com\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Dest: empty\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n';

export const KEYED_MODELS =
  'GET /v1/models HTTP/1.1\r\nHost: localhost:18090\r\nConnection: keep-alive\r\nsec-ch-ua-platform: "Android"\r\nAuthorization: Bearer spike-key\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nsec-ch-ua: "Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"\r\nsec-ch-ua-mobile: ?1\r\nAccept: */*\r\nOrigin: https://example.com\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Dest: empty\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n';

export const KEYED_CHAT_PREFLIGHT =
  'OPTIONS /v1/chat/completions HTTP/1.1\r\nHost: localhost:18090\r\nConnection: keep-alive\r\nAccept: */*\r\nAccess-Control-Request-Method: POST\r\nAccess-Control-Request-Headers: authorization,content-type\r\nOrigin: https://example.com\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Dest: empty\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n';

export const KEYED_CHAT =
  'POST /v1/chat/completions HTTP/1.1\r\nHost: localhost:18090\r\nConnection: keep-alive\r\nContent-Length: 60\r\nsec-ch-ua-platform: "Android"\r\nAuthorization: Bearer spike-key\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nsec-ch-ua: "Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"\r\nContent-Type: application/json\r\nsec-ch-ua-mobile: ?1\r\nAccept: */*\r\nOrigin: https://example.com\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Dest: empty\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n{"messages":[{"role":"user","content":"hi"}],"stream":false}';

export const KEYED_CHAT_WRONG_KEY =
  'POST /v1/chat/completions HTTP/1.1\r\nHost: localhost:18090\r\nConnection: keep-alive\r\nContent-Length: 60\r\nsec-ch-ua-platform: "Android"\r\nAuthorization: Bearer wrong\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nsec-ch-ua: "Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"\r\nContent-Type: application/json\r\nsec-ch-ua-mobile: ?1\r\nAccept: */*\r\nOrigin: https://example.com\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Dest: empty\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n{"messages":[{"role":"user","content":"hi"}],"stream":false}';

export const KEYED_MODELS_NO_BEARER =
  'GET /v1/models HTTP/1.1\r\nHost: localhost:18090\r\nConnection: keep-alive\r\nsec-ch-ua-platform: "Android"\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nsec-ch-ua: "Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"\r\nsec-ch-ua-mobile: ?1\r\nAccept: */*\r\nOrigin: https://example.com\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Dest: empty\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n';

export const KEYED_UNKNOWN_PREFLIGHT =
  'OPTIONS /v1/nope HTTP/1.1\r\nHost: localhost:18090\r\nConnection: keep-alive\r\nAccept: */*\r\nAccess-Control-Request-Method: GET\r\nAccess-Control-Request-Headers: authorization\r\nOrigin: https://example.com\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Dest: empty\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n';

export const KEYED_UNKNOWN =
  'GET /v1/nope HTTP/1.1\r\nHost: localhost:18090\r\nConnection: keep-alive\r\nsec-ch-ua-platform: "Android"\r\nAuthorization: Bearer spike-key\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nsec-ch-ua: "Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"\r\nsec-ch-ua-mobile: ?1\r\nAccept: */*\r\nOrigin: https://example.com\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Dest: empty\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n';

export const KEYED_CHAT_STREAM =
  'POST /v1/chat/completions HTTP/1.1\r\nHost: localhost:18090\r\nConnection: keep-alive\r\nContent-Length: 59\r\nsec-ch-ua-platform: "Android"\r\nAuthorization: Bearer spike-key\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nsec-ch-ua: "Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"\r\nContent-Type: application/json\r\nsec-ch-ua-mobile: ?1\r\nAccept: */*\r\nOrigin: https://example.com\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Dest: empty\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n{"messages":[{"role":"user","content":"hi"}],"stream":true}';

export const KEYED_LAN_CHAT_PREFLIGHT =
  'OPTIONS /v1/chat/completions HTTP/1.1\r\nHost: 192.168.0.81:18090\r\nConnection: keep-alive\r\nAccept: */*\r\nAccess-Control-Request-Method: POST\r\nAccess-Control-Request-Headers: authorization,content-type\r\nOrigin: https://example.com\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nSec-Fetch-Mode: cors\r\nAccept-Encoding: gzip, deflate\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n';

export const NO_KEY_MODELS =
  'GET /v1/models HTTP/1.1\r\nHost: localhost:18091\r\nConnection: keep-alive\r\nsec-ch-ua-platform: "Android"\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nsec-ch-ua: "Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"\r\nsec-ch-ua-mobile: ?1\r\nAccept: */*\r\nOrigin: https://example.com\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Dest: empty\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n';

export const NO_KEY_CHAT_PREFLIGHT =
  'OPTIONS /v1/chat/completions HTTP/1.1\r\nHost: localhost:18091\r\nConnection: keep-alive\r\nAccept: */*\r\nAccess-Control-Request-Method: POST\r\nAccess-Control-Request-Headers: content-type\r\nOrigin: https://example.com\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Dest: empty\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n';

export const NO_KEY_CHAT =
  'POST /v1/chat/completions HTTP/1.1\r\nHost: localhost:18091\r\nConnection: keep-alive\r\nContent-Length: 60\r\nsec-ch-ua-platform: "Android"\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nsec-ch-ua: "Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"\r\nContent-Type: application/json\r\nsec-ch-ua-mobile: ?1\r\nAccept: */*\r\nOrigin: https://example.com\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Dest: empty\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n{"messages":[{"role":"user","content":"hi"}],"stream":false}';

export const NO_KEY_CHAT_ANY_BEARER =
  'POST /v1/chat/completions HTTP/1.1\r\nHost: localhost:18091\r\nConnection: keep-alive\r\nContent-Length: 60\r\nsec-ch-ua-platform: "Android"\r\nAuthorization: Bearer sk-anything\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nsec-ch-ua: "Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"\r\nContent-Type: application/json\r\nsec-ch-ua-mobile: ?1\r\nAccept: */*\r\nOrigin: https://example.com\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Dest: empty\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n{"messages":[{"role":"user","content":"hi"}],"stream":false}';

export const NO_KEY_CHAT_TEXT_PLAIN =
  'POST /v1/chat/completions HTTP/1.1\r\nHost: localhost:18091\r\nConnection: keep-alive\r\nContent-Length: 60\r\nsec-ch-ua-platform: "Android"\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nsec-ch-ua: "Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"\r\nContent-Type: text/plain\r\nsec-ch-ua-mobile: ?1\r\nAccept: */*\r\nOrigin: https://example.com\r\nSec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Dest: empty\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n{"messages":[{"role":"user","content":"hi"}],"stream":false}';

export const SAME_ORIGIN_MODELS =
  'GET /v1/models HTTP/1.1\r\nHost: 192.168.0.81:18091\r\nConnection: keep-alive\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nAccept: */*\r\nReferer: http://192.168.0.81:18091/page\r\nAccept-Encoding: gzip, deflate\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n';

export const SAME_ORIGIN_CHAT =
  'POST /v1/chat/completions HTTP/1.1\r\nHost: 192.168.0.81:18091\r\nConnection: keep-alive\r\nContent-Length: 45\r\nUser-Agent: Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36\r\nContent-Type: application/json\r\nAccept: */*\r\nOrigin: http://192.168.0.81:18091\r\nReferer: http://192.168.0.81:18091/page\r\nAccept-Encoding: gzip, deflate\r\nAccept-Language: en-DE,en;q=0.9,de-DE;q=0.8,de;q=0.7,en-GB;q=0.6,en-US;q=0.5\r\n\r\n{"messages":[{"role":"user","content":"hi"}]}';
