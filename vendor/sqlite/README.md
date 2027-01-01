# SQLite 3.49.1 · Windows x64

实时战绩使用独立的 live-engine.dll。该文件来自 Windows CPython 3.12 发行版 DLLs/sqlite3.dll，原样复制并重命名。SQLite 代码属于公有领域，见 [SQLite 许可](https://sqlite.org/copyright.html)。本机验证编译选项包含 OMIT_AUTOINIT，所以 Cache.exe 在首次打开前显式调用 sqlite3_initialize。

SHA-256 8daa45684bf6688fca28d956b2e8942f2fa98f656675ce68e6d61dd869848a7a

Cache.exe 由 src/live/Cache.cs 编译。使用 Windows .NET Framework 4.x 与 System.Web.Extensions，开发和分发均不需要 Python 或 SQLite 安装程序。打包时用 npm run package:win，Cache.exe 和 live-engine.dll 必须位于同一目录。
