import com.shinoaki.wowsreplay.core.*;
import com.shinoaki.wowsreplay.core.decode.PacketDecoder;
import com.shinoaki.wowsreplay.core.decode.DecodedPayload;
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
        // Arena state seeds full HP even for ships the client has never seen.
        var observed = new HashSet<Integer>();
        var away = new HashSet<Integer>();
        var packets = file.packetIterator();
        while (packets.hasNext()) {
            var rawPacket = packets.next();
            var packet = parser.parse(rawPacket);
            if (packet == null || packet.packetType() == null || packet.payload() instanceof Packet.InvalidPayload) continue;
            var decoded = decoder.decode(packet);
            world.process(decoded, rawPacket.clock());
            if (decoded instanceof DecodedPayload.EntityCreatePayload create) {
                var entity = create.packet();
                int id = entity.entityId().value();
                away.remove(id);
                if (entity.props() != null && entity.props().containsKey("health")) observed.add(id);
            } else if (decoded instanceof DecodedPayload.PropertyChangePayload change) {
                if (change.change().kind().name().equals("HEALTH")) {
                    int id = change.change().entityId().value();
                    var state = world.entities().get(id);
                    if (state != null && state.health > 0) observed.add(id);
                }
            } else if (decoded instanceof DecodedPayload.EntityLeavePayload leave) {
                // Leaving the visible area also clears isAlive, so only trust explicit kills.
                away.add(leave.packet().entityId().value());
            }
        }
        world.finish();
        var damage = new HashMap<Integer, Double>();
        for (var hit : world.damageEvents()) damage.merge(hit.aggressorId(), (double)hit.amount(), Double::sum);
        var sunk = new HashSet<Integer>();
        for (var dead : world.deadShips()) sunk.add(dead.victimId());
        var rows = new ArrayList<Object>();
        for (var player : world.arenaPlayers().values()) {
            // Keep the 64-bit opening division ID exact across JSON and IPC.
            var opening = player.rawWithNames().get("preBattleIdOnStart");
            String division = opening instanceof Number id ? Long.toString(id.longValue())
                : Long.toString(player.prebattleId());
            int id = player.entityId();
            var state = world.entities().get(id);
            var row = new LinkedHashMap<String,Object>(Map.of("name", player.username(), "account", player.dbId(),
                "realm", Objects.toString(player.realm(), ""), "bot", player.isBot(),
                "team", player.teamId(), "division", division,
                "damage", Math.round(damage.getOrDefault(id, 0d))));
            if (state != null && state.maxHealth > 0 && Float.isFinite(state.maxHealth)) {
                row.put("maxHp", Math.round(state.maxHealth));
                if (sunk.contains(id)) {
                    row.put("hp", 0);
                    row.put("hpState", "sunk");
                } else if (observed.contains(id) && state.health > 0 && Float.isFinite(state.health)) {
                    row.put("hp", Math.min(Math.round(state.maxHealth), Math.max(1, Math.round(state.health))));
                    row.put("hpState", away.contains(id) ? "last" : "seen");
                } else {
                    row.put("hpState", "initial");
                }
            }
            rows.add(row);
        }
        System.out.println(JsonMapper.toJson(rows));
    }
}
