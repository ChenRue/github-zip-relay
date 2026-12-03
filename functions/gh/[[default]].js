// 兜底路由：/gh/ 下所有未精确匹配的路径（含多级 ref）都交给 relay 处理
export { onRequest } from './relay.js';
