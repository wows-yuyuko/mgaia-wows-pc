using System;
using System.IO;
using System.Reflection;
using System.IO.Compression;
using System.Windows.Forms;

class Install {
    [STAThread]
    static int Main(string[] args) {
        bool test = args.Length == 2 && args[0]=="--verify";
        string home = test ? Path.GetFullPath(args[1]) :
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs","WoWSDesktop");
        string stage = Path.Combine(home,Guid.NewGuid().ToString("N"));
        try {
            if (!test && MessageBox.Show("安装桌面端及独立 SQLite 到以下目录，并创建桌面快捷方式？\n"+home,
                "实时战绩与回放分析",MessageBoxButtons.OKCancel)!=DialogResult.OK) return 0;
            Directory.CreateDirectory(stage);
            using(var input=Assembly.GetExecutingAssembly().GetManifestResourceStream("desktop.zip"))
            using(var archive=new ZipArchive(input,ZipArchiveMode.Read)) {
                foreach(var item in archive.Entries) {
                    string file=Path.GetFullPath(Path.Combine(stage,item.FullName));
                    if (!file.StartsWith(stage+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("安装路径无效");
                    Directory.CreateDirectory(Path.GetDirectoryName(file));
                    if (item.Name.Length>0) item.ExtractToFile(file);
                }
            }
            string lib=Path.Combine(stage,"resources","app","vendor","sqlite");
            if (!File.Exists(Path.Combine(lib,"Cache.exe")) || !File.Exists(Path.Combine(lib,"live-engine.dll")))
                throw new InvalidDataException("SQLite 组件不完整");
            string exe=Path.Combine(stage,"APP_EXE");
            if (!File.Exists(exe)) throw new InvalidDataException("缺少主程序");
            if (test) { Console.WriteLine(stage); return 0; }
            dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic shortcut=shell.CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),"战舰世界桌面端.lnk"));
            shortcut.TargetPath=exe;
            shortcut.WorkingDirectory=stage;
            shortcut.Save();
            MessageBox.Show("已安装，双击桌面快捷方式即可使用。","安装完成");
            return 0;
        } catch(Exception e) {
            if (test) Console.Error.WriteLine(e.Message);
            else MessageBox.Show(e.Message,"安装失败");
            return 1;
        }
    }
}
