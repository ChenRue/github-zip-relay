// 签名接口：/d/sign?path=/d/owner/repo[.tar.gz]，返回带时效的 token
export { onSign as onRequest } from './relay.js';
