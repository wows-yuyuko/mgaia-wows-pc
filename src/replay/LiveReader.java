import com.shinoaki.wowsreplay.core.*;
import com.shinoaki.wowsreplay.core.decode.PacketDecoder;
import com.shinoaki.wowsreplay.core.packet.*;
import com.shinoaki.wowsreplay.core.spec.GameDataCache;
import com.shinoaki.wowsreplay.ingest.BattleWorld;
import java.nio.file.*;
import java.util.*;

// temp.wowsreplay is a growing packet stream. Its metadata lives in a separate file.
public class LiveReader {
    public static void main(String[] args) throws Exception {
        var data = Path.of(args[0]);
        var raw = Files.readString(Path.of(args[1]));
        var meta = JsonMapper.fromJson(raw, ReplayMeta.class);
        var ctor = ReplayFile.class.getDeclaredConstructor(ReplayMeta.class, String.class, byte[].class, Path.class);
        ctor.setAccessible(true);
        var file = ctor.newInstance(meta, raw, Files.readAllBytes(Path.of(args[2])), data);
        var game = GameDataCache.withMaxSize(1).gameData(file);
        var parser = new Parser(game.entitySpecs(), file.version());
        var decoder = new PacketDecoder(file.version(), game.constants());
        var world = new BattleWorld(meta, file.version(), game.constants());
        var packets = file.packetIterator();
        while (packets.hasNext()) {
            var rawPacket = packets.next();
            var packet = parser.parse(rawPacket);
            if (packet == null || packet.packetType() == null || packet.payload() instanceof Packet.InvalidPayload) continue;
            world.process(decoder.decode(packet), rawPacket.clock());
        }
        world.finish();
        var damage = new HashMap<Integer, Double>();
        for (var hit : world.damageEvents()) damage.merge(hit.aggressorId(), (double)hit.amount(), Double::sum);
        var rows = new ArrayList<Object>();
        for (var player : world.arenaPlayers().values()) {
            rows.add(Map.of("name", player.username(), "account", player.dbId(),
                "realm", Objects.toString(player.realm(), ""), "bot", player.isBot(),
                "team", player.teamId(), "damage", Math.round(damage.getOrDefault(player.entityId(), 0d))));
        }
        System.out.println(JsonMapper.toJson(rows));
    }
}
