import com.shinoaki.wowsreplay.core.ReplayFile;
import com.shinoaki.wowsreplay.dumper.ReplayDumper;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;

// 主视角排第一；同场校验和去重交由 WG 的合并器处理。
class LocalMerge {
    public static void main(String[] args) throws Exception {
        Path data = Path.of(args[0]);
        Path output = Path.of(args[1]);
        var files = new ArrayList<ReplayFile>();
        for (int i = 2; i < args.length; i++) {
            files.add(ReplayFile.fromFile(Path.of(args[i]), data));
        }
        var options = new ReplayDumper.Options(true, false, 0);
        Files.writeString(output, new ReplayDumper(files, options).dumpMergedJson());
    }
}
