# mgaia-wows-pc

Electron 桌面壳。主窗口通过网址加载 https://wows.shinoaki.com/ ，不改动 Web 项目代码。

**硬性约束：桌面端功能只能通过 Electron 在运行时注入站点。** `wows-replays-web` 只读，禁止修改源码、配置或构建产物，也禁止复制或打包站点到桌面端。所有适配代码都放在桌面端仓库。

**只读依赖**：`wows-replay-wg` 和桌面仓库中的 `vendor/wows-replay-wg/` 源码快照仅供阅读。禁止修改源码、配置或在只读仓库内构建。先核对 `DumperMain` 的参数与输出，再将已构建的 fat JAR 放入桌面端 `vendor/parser/`。适配逻辑仅在桌面端实现。

**打包后回放分析完全在本机运行。** 通过 `npm run package:win` 将 Java 运行时、解析 JAR、游戏版本数据、地图和样例随桌面端发布。无需用户安装 Java、访问源码仓库或连接线上解析服务。网站加载失败时可在占位页打开本地回放分析。缺少对应版本数据时在本地报错，禁止上传回放或在线补取数据。

**实时战绩**：桌面端先查本地库，欧服缓存服务器用 Node 内置 `fetch` 直连 Vortex。参见 [启动与缓存配置](./doc/实时战绩方案.md#4-本机缓存和缓存服务器) 和 [数据接口与实测记录](./doc/实时战绩数据接口.md)。

## 启动

```
npm install
npm start
```

开发时回放分析需要 JDK 25。默认使用 `C:\Program Files\Eclipse Adoptium\jdk-25.0.5.10002-hotspot\bin\java.exe`，也可用 `WOWS_JAVA` 或 `JAVA_HOME` 覆盖。用环境变量 `WEB_URL` 可以换成别的地址。站点加载失败时显示 `src/renderer/placeholder/index.html`。

实时战绩会读取本机当前对局。历史战绩需要缓存服务器，地址来自 `WOWS_LIVE_URL` 或根目录的 `live-service.json`。细节见 [doc/实时战绩方案.md](./doc/实时战绩方案.md)。

项目文档见 [doc/README.md](./doc/README.md)。接手项目先读 [doc/接手进度.md](./doc/接手进度.md)，再读 [doc/项目说明.md](./doc/项目说明.md)。

## Windows 打包

安装依赖后将 `JAVA_HOME` 指向 JDK 25，运行 `npm run package:win`。自检通过后分发整个 `dist/win-unpacked/` 目录，运行其中的 `mgaia-wows-pc.exe`。再次打包前请先移走旧输出目录。安装包需要先执行 `node scripts/package-win.js --live`，再运行 `node scripts/setup.js`。
