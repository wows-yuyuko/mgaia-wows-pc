// Ship the SQLite engine beside this helper. Keep all SQL in this process, away from the renderer.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Collections.Generic;

class Cache {
    const string Lib = "live-engine.dll";
    [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)]
    static extern int sqlite3_open16([MarshalAs(UnmanagedType.LPWStr)] string file, out IntPtr db);
    [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)]
    static extern int sqlite3_close(IntPtr db);
    [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)]
    static extern IntPtr sqlite3_errmsg16(IntPtr db);
    [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)]
    static extern int sqlite3_exec(IntPtr db, byte[] sql, Callback cb, IntPtr ctx, IntPtr error);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    delegate int Callback(IntPtr ctx, int count, IntPtr values, IntPtr names);
    [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)]
    static extern int sqlite3_initialize();
    static IntPtr db;
    static readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 128*1024*1024 };
    static string Quote(string value) {
        return "'" + value.Replace("\0", "").Replace("'", "''") + "'";
    }
    static void Exec(string sql, Callback cb = null) {
        if (sqlite3_exec(db, Encoding.UTF8.GetBytes(sql + "\0"), cb, IntPtr.Zero, IntPtr.Zero) != 0)
            throw new Exception(Marshal.PtrToStringUni(sqlite3_errmsg16(db)));
    }
    static void Main(string[] args) { try { Run(args); } catch (Exception ex) { Console.Error.WriteLine(ex.GetType().Name + ex.Message); Environment.Exit(2); } }
    static void Run(string[] args) {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        if (sqlite3_initialize()!=0 || sqlite3_open16(args[0], out db) != 0) Environment.Exit(1);
        try {
            Exec("PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS cache(k TEXT PRIMARY KEY, stamp INTEGER, body TEXT); CREATE INDEX IF NOT EXISTS age ON cache(stamp)");
            string line;
            while ((line = Console.ReadLine()) != null) {
                try {
                    var q = json.Deserialize<Dictionary<string,string>>(line);
                    var result = new List<string>();
                    Exec("BEGIN IMMEDIATE");
                    foreach (var pair in q) {
                        string key = Quote(pair.Key);
                        if (pair.Key == "clean") {
                            Exec("DELETE FROM cache WHERE k LIKE 'stat:%' AND stamp < " + long.Parse(pair.Value));
                            Exec("SELECT changes()", (ctx,n,v,h)=>{result.Add(Marshal.PtrToStringAnsi(Marshal.ReadIntPtr(v)));return 0;});
                        } else if (pair.Value == null) {
                            Exec("SELECT body FROM cache WHERE k=" + key, (ctx,n,v,h)=>{
                                IntPtr ptr = Marshal.ReadIntPtr(v);
                                int length = 0;
                                while (Marshal.ReadByte(ptr, length)!=0) length++;
                                var bytes = new byte[length];
                                Marshal.Copy(ptr, bytes, 0, length);
                                result.Add(Encoding.UTF8.GetString(bytes));
                                return 0;
                            });
                        } else if (pair.Value == "") {
                            Exec("DELETE FROM cache WHERE k="+key);
                        } else {
                            var stamp = long.Parse(pair.Value.Split(':')[0]);
                            string body = Quote(pair.Value.Substring(pair.Value.IndexOf(':')+1));
                            Exec("INSERT OR REPLACE INTO cache SELECT "+key+","+stamp+","+body+" WHERE NOT EXISTS(SELECT 1 FROM cache WHERE k="+key+" AND stamp>"+stamp+")");
                        }
                    }
                    Exec("COMMIT");
                    Console.WriteLine("["+String.Join(",", result)+"]");
                } catch(Exception e) {
                    sqlite3_exec(db, Encoding.UTF8.GetBytes("ROLLBACK\0"), null, IntPtr.Zero, IntPtr.Zero);
                    Console.WriteLine(json.Serialize(new {error=e.Message}));
                }
            }
        } finally { sqlite3_close(db); }
    }
}
