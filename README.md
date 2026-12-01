# URL to BlurHash

一个完全在浏览器中运行的 BlurHash 生成工具。所有图片读取、像素处理和 BlurHash 编码均在用户设备上完成，不上传图片，不调用服务端 API。

## 功能

- 输入单个远程图片 URL 生成 BlurHash
- 批量粘贴最多 20 个图片 URL，逐个生成并支持复制全部 Hash 或 Markdown
- 拖放或选择最多 20 张本地图片生成 BlurHash（每张最大 10MB）
- 单张图片加载最多等待 20 秒，超过 2000 万像素的图片会提示先缩小再处理
- 图片缩放后最长边限制为 512 像素，再进行 BlurHash 编码
- 图片预览、原始 BlurHash、Markdown 图片语法和 Fragment URL
- 支持粘贴图片链接、Markdown 图片或带 `#blurhash` 的链接
- 图片像素读取和 BlurHash 编码全部在浏览器本地执行
- 不上传本地文件，不使用 Cloudflare Pages Functions、图片代理或其他后端
- 移动端友好的响应式界面
- MIT 开源

## 远程图片与 CORS

远程图片直接由浏览器加载。为了让 Canvas 读取图片像素，图片所在网站必须通过 CORS 允许当前网页来源访问。若图片服务器没有开放 CORS，浏览器会阻止读取像素，工具将提示失败。

这是浏览器同源安全策略的限制。纯客户端网页不能绕过其他网站的 CORS 设置，也不会通过服务端代理规避限制。遇到这种情况，可以下载图片后使用本地文件拖放或选择功能。

## 本地开发

```bash
npm install
npm run dev
```

生产构建：

```bash
npm run build
npm run preview
```

## 静态部署

本项目只需要静态网站托管。构建命令为 `npm run build`，输出目录为 `dist`。

可部署到 Cloudflare Pages、GitHub Pages 或任何静态网站托管平台。部署时不需要配置 Functions、Workers、API 路由、环境变量或后端服务。

## 隐私

- 远程图片由浏览器直接向图片源站请求。
- 本地图片只在浏览器内存中处理。
- 不会把图片上传到本项目的服务器，因为本项目没有图片处理服务器。
- BlurHash 在浏览器中生成。

## License

MIT
