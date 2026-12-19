// The game version the live tests play, and the Java that runs their server.
//
// A live script starts a server from MC_TEST_SERVER_JAR and must tell the bot the same version, or the bot
// speaks the wrong protocol and is kicked at login. Every script takes the version from here, so a move to a
// newer game version changes one line.
//
// MC_TEST_VERSION runs the scripts against another server jar. A Minecraft 26.1 server needs Java 25, which
// runs the older servers too; MC_TEST_JAVA names another Java.
export const GAME_VERSION = process.env.MC_TEST_VERSION || '26.1.2';
export const TEST_JAVA = process.env.MC_TEST_JAVA || '/usr/lib/jvm/java-25-openjdk-amd64/bin/java';
