const path = require('path')

const root = path.resolve(__dirname, '..', '..')
const bundled = path.basename(root) === 'app' && path.basename(path.dirname(root)) === 'resources'
const java = bundled
  ? path.join(root, 'vendor', 'runtime', 'bin', 'java.exe')
  : process.env.WOWS_JAVA || (process.env.JAVA_HOME
    ? path.join(process.env.JAVA_HOME, 'bin', 'java.exe')
    : 'C:\\Program Files\\Eclipse Adoptium\\jdk-25.0.5.10002-hotspot\\bin\\java.exe')

module.exports = {
  root,
  java,
  jar: (!bundled && process.env.WOWS_REPLAY_JAR) || path.join(root, 'vendor', 'parser', 'wows-replay-wg-main-1.0.0-SNAPSHOT-all.jar'),
  data: (!bundled && process.env.WOWS_DATA) || path.join(root, 'resources', 'wows-data')
}
