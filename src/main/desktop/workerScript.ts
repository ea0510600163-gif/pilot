export const PS_WORKER_SCRIPT = `
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$csharp = @'
using System;
using System.Text;
using System.Threading;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Automation;

public class NtDesktopWin32 {
    [DllImport("user32.dll")]
    public static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("winmm.dll")]
    public static extern uint timeBeginPeriod(uint uPeriod);

    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int X, int Y);

    [DllImport("user32.dll")]
    public static extern IntPtr WindowFromPoint(POINT point);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);

    [DllImport("user32.dll")]
    public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    public static extern int GetSystemMetrics(int nIndex);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsZoomed(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    public delegate IntPtr MouseHookProc(int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr SetWindowsHookEx(int idHook, MouseHookProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll")]
    public static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    public static extern IntPtr DispatchMessage(ref MSG lpMsg);

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool PostMessage(IntPtr hWnd, uint Msg, UIntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);

    [DllImport("user32.dll")]
    public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern IntPtr GetParent(IntPtr hWnd);

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
        public uint type;
        public INPUTUNION U;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct INPUTUNION {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    public const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
    public const uint MOUSEEVENTF_WHEEL = 0x0800;
    public const uint MOUSEEVENTF_HWHEEL = 0x01000;

    public const uint INPUT_KEYBOARD = 1;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint KEYEVENTF_UNICODE = 0x0004;

    public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    public static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);
    public const uint SWP_NOSIZE = 0x0001;
    public const uint SWP_NOMOVE = 0x0002;
    public const uint SWP_NOZORDER = 0x0004;
    public const uint SWP_NOACTIVATE = 0x0010;
    public const uint SWP_SHOWWINDOW = 0x0040;

    [StructLayout(LayoutKind.Sequential)]
    public struct MSG {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public POINT pt;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MSLLHOOKSTRUCT {
        public POINT pt;
        public uint mouseData;
        public uint flags;
        public uint time;
        public UIntPtr dwExtraInfo;
    }

    private static readonly Random rng = new Random();

    private static IntPtr mouseHookHandle = IntPtr.Zero;
    private static MouseHookProc mouseHookProc;
    private static volatile bool mouseHookReady = false;
    private static int hardwareMouseCounter = 0;
    private static int lastHardwareTick = Environment.TickCount - 100000;
    private static int shieldUntil = Environment.TickCount;
    private static int shieldDx = 0;
    private static int shieldDy = 0;
    private static volatile int commandedX = int.MinValue / 2;
    private static volatile int commandedY = int.MinValue / 2;
    private static int parkedX = -1;
    private static int parkedY = -1;
    private static int parkedHwCounter = 0;
    private static bool buttonParked = false;

    public static volatile bool LastPlaced = false;
    public static volatile bool LastInterfered = false;
    public static volatile bool LastAborted = false;
    public static volatile bool LastRestored = false;
    public static volatile int LastFinalX = -1;
    public static volatile int LastFinalY = -1;

    static NtDesktopWin32() {
        try {
            if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware();
        } catch { try { SetProcessDPIAware(); } catch {} }
        try { timeBeginPeriod(1); } catch {}
        try { StartMouseHook(); } catch { mouseHookReady = false; }
    }

    private static IntPtr MouseHookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
        try {
            if (nCode >= 0 && lParam != IntPtr.Zero) {
                MSLLHOOKSTRUCT data = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
                if ((data.flags & 0x1) == 0) {
                    bool ownEcho = Math.Abs(data.pt.X - commandedX) <= 2 && Math.Abs(data.pt.Y - commandedY) <= 2;
                    if (!ownEcho) {
                        Volatile.Write(ref lastHardwareTick, Environment.TickCount);
                        if (wParam.ToInt64() == 0x200 && unchecked(Volatile.Read(ref shieldUntil) - Environment.TickCount) > 0) {
                            Interlocked.Add(ref shieldDx, data.pt.X - commandedX);
                            Interlocked.Add(ref shieldDy, data.pt.Y - commandedY);
                            return new IntPtr(1);
                        }
                        Interlocked.Increment(ref hardwareMouseCounter);
                    }
                }
            }
        } catch { }
        return CallNextHookEx(mouseHookHandle, nCode, wParam, lParam);
    }

    private static void StartMouseHook() {
        mouseHookProc = MouseHookCallback;
        Thread th = new Thread(() => {
            try {
                IntPtr hMod = Marshal.GetHINSTANCE(typeof(NtDesktopWin32).Module);
                mouseHookHandle = SetWindowsHookEx(14, mouseHookProc, hMod, 0);
                mouseHookReady = mouseHookHandle != IntPtr.Zero;
                MSG msg;
                while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) {
                    TranslateMessage(ref msg);
                    DispatchMessage(ref msg);
                }
                mouseHookReady = false;
                if (mouseHookHandle != IntPtr.Zero) UnhookWindowsHookEx(mouseHookHandle);
            } catch { mouseHookReady = false; }
        });
        th.IsBackground = true;
        th.Name = "NtMouseHook";
        th.Start();
    }

    private static int HardwareCounter() { return Volatile.Read(ref hardwareMouseCounter); }

    private static bool WaitUserIdle(int quietMs, int maxMs) {
        if (!mouseHookReady) return true;
        int start = Environment.TickCount;
        while (unchecked(Environment.TickCount - Volatile.Read(ref lastHardwareTick)) < quietMs) {
            if (unchecked(Environment.TickCount - start) >= maxMs) return false;
            Thread.Sleep(15);
        }
        return true;
    }

    private static void BeginShield(int ms) {
        Interlocked.Exchange(ref shieldDx, 0);
        Interlocked.Exchange(ref shieldDy, 0);
        Volatile.Write(ref shieldUntil, Environment.TickCount + ms);
    }

    private static POINT EndShield() {
        Volatile.Write(ref shieldUntil, Environment.TickCount);
        POINT d;
        d.X = Interlocked.Exchange(ref shieldDx, 0);
        d.Y = Interlocked.Exchange(ref shieldDy, 0);
        return d;
    }

    private static void RestoreShielded(int targetX, int targetY, int savedX, int savedY) {
        POINT d = EndShield();
        if (savedX < 0 || savedY < 0) return;
        int rx = savedX + d.X, ry = savedY + d.Y;
        if (CursorAt(targetX, targetY, 3)) CommandCursorPos(rx, ry);
        LastRestored = CursorAt(rx, ry, 3);
        if (LastRestored) { LastFinalX = rx; LastFinalY = ry; }
    }

    private static bool UserMovedSince(int counter) {
        return mouseHookReady && Volatile.Read(ref hardwareMouseCounter) != counter;
    }

    private static void CommandCursorPos(int x, int y) {
        commandedX = x;
        commandedY = y;
        SetCursorPos(x, y);
    }

    public static void WarpCursor(int x, int y) { CommandCursorPos(x, y); }

    public const uint INPUT_MOUSE = 0;
    public const uint MOUSEEVENTF_MOVE = 0x0001;
    public const uint MOUSEEVENTF_ABSOLUTE = 0x8000;

    private static int AbsCoord(int v, int originMetric, int sizeMetric) {
        int origin = GetSystemMetrics(originMetric);
        int size = Math.Max(1, GetSystemMetrics(sizeMetric));
        double n = (v - origin) * 65535.0 / size;
        if (n < 0) return 0;
        if (n > 65535) return 65535;
        return (int)Math.Round(n);
    }

    private static INPUT MouseInput(int dx, int dy, uint flags, uint data) {
        INPUT inp = new INPUT();
        inp.type = INPUT_MOUSE;
        inp.U.mi.dx = dx;
        inp.U.mi.dy = dy;
        inp.U.mi.mouseData = (uint)data;
        inp.U.mi.dwFlags = flags;
        inp.U.mi.time = 0;
        inp.U.mi.dwExtraInfo = IntPtr.Zero;
        return inp;
    }

    private static bool SendAll(INPUT[] arr) {
        if (arr.Length == 0) return true;
        return SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT))) == (uint)arr.Length;
    }

    private static bool CursorAt(int x, int y, int tol) {
        POINT p;
        return GetCursorPos(out p) && Math.Abs(p.X - x) <= tol && Math.Abs(p.Y - y) <= tol;
    }

    private static void RestoreIfStillAt(int targetX, int targetY, int restoreX, int restoreY) {
        if (restoreX < 0 || restoreY < 0) return;
        if (CursorAt(targetX, targetY, 3)) CommandCursorPos(restoreX, restoreY);
    }

    private static bool TryMoveTo(int x, int y) {
        commandedX = x;
        commandedY = y;
        int ax = AbsCoord(x, 76, 78);
        int ay = AbsCoord(y, 77, 79);
        if (!SendAll(new INPUT[] { MouseInput(ax, ay, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, 0) })) return false;
        return CursorAt(x, y, 3);
    }

    public static int ScreenWidth() { return GetSystemMetrics(0); }
    public static int ScreenHeight() { return GetSystemMetrics(1); }
    public static int VirtualScreenX() { return GetSystemMetrics(76); }
    public static int VirtualScreenY() { return GetSystemMetrics(77); }
    public static int VirtualScreenWidth() { return Math.Max(1, GetSystemMetrics(78)); }
    public static int VirtualScreenHeight() { return Math.Max(1, GetSystemMetrics(79)); }

    public static string ActiveWindowTitle() {
        IntPtr h = GetForegroundWindow();
        if (h == IntPtr.Zero) return "";
        StringBuilder sb = new StringBuilder(512);
        GetWindowText(h, sb, 512);
        return sb.ToString();
    }

    public static string ActiveWindowProcess() {
        IntPtr h = GetForegroundWindow();
        if (h == IntPtr.Zero) return "";
        uint pid = 0;
        GetWindowThreadProcessId(h, out pid);
        try { return Process.GetProcessById((int)pid).ProcessName; } catch { return ""; }
    }

    public static int AutoDuration(double dist) {
        double d = 52 + 28 * Math.Log(1 + dist / 80.0, 2);
        d += rng.Next(-6, 10);
        return (int)Math.Max(50, Math.Min(185, d));
    }

    private static double Smoother(double t) { return t * t * t * (t * (t * 6 - 15) + 10); }

    public static bool SettleAt(int x, int y) {
        for (int k = 0; k < 4; k++) {
            CommandCursorPos(x, y);
            POINT p;
            if (GetCursorPos(out p) && Math.Abs(p.X - x) <= 1 && Math.Abs(p.Y - y) <= 1) return true;
            Thread.Sleep(5);
        }
        return false;
    }

    public static void SmoothMove(int targetX, int targetY, int durationMs, bool straight = false) {
        LastPlaced = false;
        LastInterfered = false;
        LastAborted = false;
        LastRestored = false;
        LastFinalX = targetX;
        LastFinalY = targetY;
        int hw0 = HardwareCounter();
        POINT start;
        if (!GetCursorPos(out start)) { SettleAt(targetX, targetY); LastPlaced = CursorAt(targetX, targetY, 3); LastInterfered = UserMovedSince(hw0); return; }
        double dx = targetX - start.X;
        double dy = targetY - start.Y;
        double dist = Math.Sqrt(dx * dx + dy * dy);
        if (dist < 3) { SettleAt(targetX, targetY); LastPlaced = CursorAt(targetX, targetY, 3); LastInterfered = UserMovedSince(hw0); return; }
        if (durationMs < 0) durationMs = AutoDuration(dist);
        if (durationMs > 2500) durationMs = 2500;
        if (durationMs <= 8) { SettleAt(targetX, targetY); LastPlaced = CursorAt(targetX, targetY, 3); LastInterfered = UserMovedSince(hw0); return; }

        double nx = -dy / dist;
        double ny = dx / dist;
        double bend = straight ? 0 : Math.Min(28.0, dist * 0.045) * (rng.Next(0, 2) == 0 ? 1 : -1) * (0.5 + rng.NextDouble() * 0.5);
        double c1x = start.X + dx * 0.30 + nx * bend, c1y = start.Y + dy * 0.30 + ny * bend;
        double c2x = start.X + dx * 0.72 + nx * bend * 0.5, c2y = start.Y + dy * 0.72 + ny * bend * 0.5;

        int steps = Math.Max(8, Math.Min(45, durationMs / 6));
        Stopwatch sw = Stopwatch.StartNew();
        int lastX = start.X, lastY = start.Y;
        for (int i = 1; i <= steps; i++) {
            if (UserMovedSince(hw0)) { LastAborted = true; LastInterfered = true; LastFinalX = lastX; LastFinalY = lastY; return; }
            POINT now;
            if (i > 1 && GetCursorPos(out now) && (Math.Abs(now.X - lastX) > 12 || Math.Abs(now.Y - lastY) > 12)) { LastAborted = true; LastFinalX = lastX; LastFinalY = lastY; return; }
            double t = Smoother((double)i / steps);
            double u = 1.0 - t;
            double px = u * u * u * start.X + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * targetX;
            double py = u * u * u * start.Y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * targetY;
            lastX = (int)Math.Round(px);
            lastY = (int)Math.Round(py);
            CommandCursorPos(lastX, lastY);
            int due = (int)((long)durationMs * i / steps);
            int wait = due - (int)sw.ElapsedMilliseconds;
            if (wait > 0) Thread.Sleep(wait);
        }
        LastInterfered = UserMovedSince(hw0);
        if (LastInterfered) { LastAborted = true; LastFinalX = lastX; LastFinalY = lastY; return; }
        if (CursorAt(lastX, lastY, 6)) SettleAt(targetX, targetY);
        LastPlaced = CursorAt(targetX, targetY, 3);
        LastFinalX = targetX;
        LastFinalY = targetY;
    }

    public static void Click(string button, int x, int y, int count, int moveMs) {
        LastPlaced = false;
        LastInterfered = false;
        LastAborted = false;
        LastRestored = false;
        LastFinalX = x;
        LastFinalY = y;
        if (x >= 0 && y >= 0 && !WaitUserIdle(160, 1500)) return;
        int hw0 = HardwareCounter();
        uint down = MOUSEEVENTF_LEFTDOWN;
        uint up = MOUSEEVENTF_LEFTUP;
        if (button == "right") { down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; }
        else if (button == "middle") { down = MOUSEEVENTF_MIDDLEDOWN; up = MOUSEEVENTF_MIDDLEUP; }
        bool haveTarget = x >= 0 && y >= 0;
        int savedX = -1, savedY = -1;
        if (haveTarget) {
            POINT saved;
            if (!GetCursorPos(out saved)) return;
            savedX = saved.X; savedY = saved.Y;
            BeginShield(250);
            if (!TryMoveTo(x, y)) { EndShield(); LastInterfered = UserMovedSince(hw0); return; }
            LastPlaced = true;
            Thread.Sleep(2);
        } else LastPlaced = true;
        try {
            int n = Math.Max(1, Math.Min(3, count));
            for (int i = 0; i < n; i++) {
                if (UserMovedSince(hw0)) { LastPlaced = false; break; }
                SendAll(new INPUT[] { MouseInput(0, 0, down, 0) });
                Thread.Sleep(6);
                SendAll(new INPUT[] { MouseInput(0, 0, up, 0) });
                if (i + 1 < n) Thread.Sleep(14);
            }
        } finally {
            LastInterfered = UserMovedSince(hw0);
            if (haveTarget) { if (LastInterfered) EndShield(); else RestoreShielded(x, y, savedX, savedY); }
        }
    }

    public static void MouseButton(string button, bool isDown, int x, int y, int moveMs, int restoreX = -1, int restoreY = -1) {
        LastPlaced = false;
        LastInterfered = false;
        LastAborted = false;
        LastRestored = false;
        LastFinalX = x;
        LastFinalY = y;
        uint flag = isDown ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP;
        if (button == "right") flag = isDown ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP;
        else if (button == "middle") flag = isDown ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP;
        bool haveTarget = x >= 0 && y >= 0;
        if (isDown) {
            if (haveTarget && !WaitUserIdle(160, 1500)) return;
            int hw0 = HardwareCounter();
            int sx = -1, sy = -1;
            POINT cur;
            if (GetCursorPos(out cur)) { sx = cur.X; sy = cur.Y; }
            bool placed = true;
            if (haveTarget) {
                placed = TryMoveTo(x, y);
                if (placed) Thread.Sleep(2);
            }
            LastPlaced = placed;
            LastInterfered = UserMovedSince(hw0);
            if (haveTarget && !placed) return;
            if (LastInterfered) { LastPlaced = false; return; }
            if (sx >= 0) { parkedX = sx; parkedY = sy; parkedHwCounter = hw0; buttonParked = true; }
            SendAll(new INPUT[] { MouseInput(0, 0, flag, 0) });
            return;
        }
        bool interfered = buttonParked && UserMovedSince(parkedHwCounter);
        LastInterfered = interfered;
        bool upPlaced = true;
        if (haveTarget && !interfered) {
            upPlaced = TryMoveTo(x, y);
            if (upPlaced) Thread.Sleep(2);
        }
        SendAll(new INPUT[] { MouseInput(0, 0, flag, 0) });
        LastPlaced = upPlaced;
        if (haveTarget) { LastFinalX = x; LastFinalY = y; }
        if (!interfered && upPlaced) {
            if (buttonParked && mouseHookReady) { CommandCursorPos(parkedX, parkedY); LastRestored = true; LastFinalX = parkedX; LastFinalY = parkedY; }
            else if (haveTarget) { RestoreIfStillAt(x, y, restoreX, restoreY); LastRestored = restoreX >= 0 && CursorAt(restoreX, restoreY, 3); if (LastRestored) { LastFinalX = restoreX; LastFinalY = restoreY; } }
        }
        buttonParked = false;
        parkedX = -1;
        parkedY = -1;
    }

    public static void Scroll(string dir, int amount, int x, int y, int moveMs) {
        LastPlaced = false;
        LastInterfered = false;
        LastAborted = false;
        LastRestored = false;
        LastFinalX = x;
        LastFinalY = y;
        if (x >= 0 && y >= 0 && !WaitUserIdle(160, 1500)) return;
        int hw0 = HardwareCounter();
        bool haveTarget = x >= 0 && y >= 0;
        int savedX = -1, savedY = -1;
        if (haveTarget) {
            POINT saved;
            if (!GetCursorPos(out saved)) return;
            savedX = saved.X; savedY = saved.Y;
            BeginShield(250);
            if (!TryMoveTo(x, y)) { EndShield(); LastInterfered = UserMovedSince(hw0); return; }
            LastPlaced = true;
            Thread.Sleep(2);
        } else LastPlaced = true;
        try {
            if (UserMovedSince(hw0)) LastPlaced = false;
            int clicks = Math.Max(1, Math.Min(60, amount));
            bool horizontal = (dir == "left" || dir == "right");
            int sign = (dir == "up" || dir == "right") ? 1 : -1;
            uint wheelFlag = horizontal ? MOUSEEVENTF_HWHEEL : MOUSEEVENTF_WHEEL;
            INPUT[] batch = new INPUT[clicks];
            for (int i = 0; i < clicks; i++) batch[i] = MouseInput(0, 0, wheelFlag, (uint)(120 * sign));
            if (LastPlaced) SendAll(batch);
        } finally {
            LastInterfered = UserMovedSince(hw0);
            if (haveTarget) { if (LastInterfered) EndShield(); else RestoreShielded(x, y, savedX, savedY); }
        }
    }

    public static void DragPath(int startX, int startY, int targetX, int targetY, int durationMs, int restoreX, int restoreY) {
        LastPlaced = false;
        LastInterfered = false;
        LastAborted = false;
        LastRestored = false;
        LastFinalX = startX;
        LastFinalY = startY;
        if (!WaitUserIdle(160, 1500)) return;
        int hw0 = HardwareCounter();
        int rx = restoreX, ry = restoreY;
        POINT cur;
        if (rx < 0 && GetCursorPos(out cur)) { rx = cur.X; ry = cur.Y; }
        if (!TryMoveTo(startX, startY)) { LastInterfered = UserMovedSince(hw0); return; }
        Thread.Sleep(4);
        bool aborted = false;
        bool downSent = false;
        int lastX = startX, lastY = startY;
        try {
            SendAll(new INPUT[] { MouseInput(0, 0, MOUSEEVENTF_LEFTDOWN, 0) });
            downSent = true;
            Thread.Sleep(10);
            int total = Math.Max(40, Math.Min(3000, durationMs));
            Stopwatch sw = Stopwatch.StartNew();
            while (true) {
                if (UserMovedSince(hw0)) { aborted = true; LastInterfered = true; break; }
                double t = Math.Min(1.0, (double)sw.ElapsedMilliseconds / total);
                double e = Smoother(t);
                int px = (int)Math.Round(startX + (targetX - startX) * e);
                int py = (int)Math.Round(startY + (targetY - startY) * e);
                POINT now;
                if (GetCursorPos(out now) && (Math.Abs(now.X - lastX) > 14 || Math.Abs(now.Y - lastY) > 14)) { aborted = true; break; }
                lastX = px; lastY = py;
                CommandCursorPos(px, py);
                if (t >= 1.0) break;
                int due = (int)Math.Round(total * t);
                int wait = due + 8 - (int)sw.ElapsedMilliseconds;
                if (wait > 0) Thread.Sleep(wait);
            }
        } finally {
            if (downSent) SendAll(new INPUT[] { MouseInput(0, 0, MOUSEEVENTF_LEFTUP, 0) });
        }
        LastFinalX = lastX;
        LastFinalY = lastY;
        LastAborted = aborted;
        LastPlaced = downSent && !aborted;
        if (!LastInterfered) LastInterfered = UserMovedSince(hw0);
        if (!aborted) RestoreIfStillAt(targetX, targetY, rx, ry);
        LastRestored = !aborted && rx >= 0 && CursorAt(rx, ry, 3);
        if (LastRestored) { LastFinalX = rx; LastFinalY = ry; }
    }

    public static void DragPathPoints(int[] xs, int[] ys, int durationMs, int restoreX, int restoreY) {
        LastPlaced = false;
        LastInterfered = false;
        LastAborted = false;
        LastRestored = false;
        if (xs == null || ys == null || xs.Length < 2 || xs.Length != ys.Length) return;
        LastFinalX = xs[0];
        LastFinalY = ys[0];
        if (!WaitUserIdle(160, 1500)) return;
        int hw0 = HardwareCounter();
        int rx = restoreX, ry = restoreY;
        POINT cur;
        if (rx < 0 && GetCursorPos(out cur)) { rx = cur.X; ry = cur.Y; }
        if (!TryMoveTo(xs[0], ys[0])) { LastInterfered = UserMovedSince(hw0); return; }
        Thread.Sleep(4);
        double[] cum = new double[xs.Length];
        for (int i = 1; i < xs.Length; i++) {
            double seg = Math.Sqrt(Math.Pow(xs[i] - xs[i - 1], 2) + Math.Pow(ys[i] - ys[i - 1], 2));
            cum[i] = cum[i - 1] + seg;
        }
        double totalDist = Math.Max(1.0, cum[xs.Length - 1]);
        bool aborted = false;
        bool downSent = false;
        int lastX = xs[0], lastY = ys[0];
        try {
            SendAll(new INPUT[] { MouseInput(0, 0, MOUSEEVENTF_LEFTDOWN, 0) });
            downSent = true;
            Thread.Sleep(10);
            int total = Math.Max(40, Math.Min(4000, durationMs));
            Stopwatch sw = Stopwatch.StartNew();
            while (true) {
                if (UserMovedSince(hw0)) { aborted = true; LastInterfered = true; break; }
                double t = Math.Min(1.0, (double)sw.ElapsedMilliseconds / total);
                double e = Smoother(t);
                double d = e * totalDist;
                int k = 0;
                while (k < xs.Length - 1 && cum[k + 1] < d) k++;
                double segLen = Math.Max(1.0, cum[k + 1] - cum[k]);
                double frac = Math.Max(0.0, Math.Min(1.0, (d - cum[k]) / segLen));
                int px = (int)Math.Round(xs[k] + (xs[k + 1] - xs[k]) * frac);
                int py = (int)Math.Round(ys[k] + (ys[k + 1] - ys[k]) * frac);
                POINT now;
                if (GetCursorPos(out now) && (Math.Abs(now.X - lastX) > 14 || Math.Abs(now.Y - lastY) > 14)) { aborted = true; break; }
                lastX = px; lastY = py;
                CommandCursorPos(px, py);
                if (t >= 1.0) break;
                int due = (int)Math.Round(total * t);
                int wait = due + 8 - (int)sw.ElapsedMilliseconds;
                if (wait > 0) Thread.Sleep(wait);
            }
        } finally {
            if (downSent) SendAll(new INPUT[] { MouseInput(0, 0, MOUSEEVENTF_LEFTUP, 0) });
        }
        LastFinalX = lastX;
        LastFinalY = lastY;
        LastAborted = aborted;
        LastPlaced = downSent && !aborted;
        if (!LastInterfered) LastInterfered = UserMovedSince(hw0);
        if (!aborted) RestoreIfStillAt(xs[xs.Length - 1], ys[ys.Length - 1], rx, ry);
        LastRestored = !aborted && rx >= 0 && CursorAt(rx, ry, 3);
        if (LastRestored) { LastFinalX = rx; LastFinalY = ry; }
    }

    private static void FlushUnicode(List<ushort> buf) {
        if (buf.Count == 0) return;
        INPUT[] inputs = new INPUT[buf.Count * 2];
        for (int i = 0; i < buf.Count; i++) {
            inputs[2 * i].type = INPUT_KEYBOARD;
            inputs[2 * i].U.ki.wVk = 0;
            inputs[2 * i].U.ki.wScan = buf[i];
            inputs[2 * i].U.ki.dwFlags = KEYEVENTF_UNICODE;
            inputs[2 * i + 1].type = INPUT_KEYBOARD;
            inputs[2 * i + 1].U.ki.wVk = 0;
            inputs[2 * i + 1].U.ki.wScan = buf[i];
            inputs[2 * i + 1].U.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
        }
        SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
        buf.Clear();
    }

    public static void TypeUnicode(string text, int delayMs) {
        if (string.IsNullOrEmpty(text)) return;
        IntPtr fg0 = GetForegroundWindow();
        bool burst = delayMs <= 0 || text.Length > 70;
        int baseD = delayMs > 0 ? Math.Min(40, delayMs) : 6;
        List<ushort> buf = new List<ushort>();
        for (int idx = 0; idx < text.Length; idx++) {
            if (fg0 != IntPtr.Zero && GetForegroundWindow() != fg0) return;
            char ch = text[idx];
            if (ch == (char)13) continue;
            if (ch == (char)10 || ch == (char)9) {
                FlushUnicode(buf);
                byte vk = ch == (char)10 ? (byte)0x0D : (byte)0x09;
                keybd_event(vk, 0, 0, UIntPtr.Zero);
                Thread.Sleep(10);
                keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
                Thread.Sleep(burst ? 2 : 12);
                continue;
            }
            buf.Add((ushort)ch);
            if (burst) {
                if (buf.Count >= 64 && !(char.IsHighSurrogate(ch) && idx + 1 < text.Length)) { FlushUnicode(buf); Thread.Sleep(1); }
                continue;
            }
            if (buf.Count >= 2) {
                FlushUnicode(buf);
                Thread.Sleep(Math.Max(3, baseD));
            }
        }
        FlushUnicode(buf);
    }

    public static void PressVk(byte[] modifiers, byte mainKey, int holdMs) {
        foreach (byte m in modifiers) {
            keybd_event(m, 0, 0, UIntPtr.Zero);
            Thread.Sleep(12);
        }
        if (mainKey != 0) {
            keybd_event(mainKey, 0, 0, UIntPtr.Zero);
            Thread.Sleep(Math.Max(25, Math.Min(5000, holdMs)));
            keybd_event(mainKey, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        } else if (holdMs > 0) {
            Thread.Sleep(Math.Min(5000, holdMs));
        }
        for (int i = modifiers.Length - 1; i >= 0; i--) {
            Thread.Sleep(10);
            keybd_event(modifiers[i], 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        }
    }

    public static bool IsForeground(IntPtr hWnd) {
        return hWnd != IntPtr.Zero && GetForegroundWindow() == hWnd;
    }

    private static bool ForceForeground(IntPtr hWnd) {
        IntPtr fg = GetForegroundWindow();
        uint dummy = 0;
        uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out dummy) : 0;
        uint targetThread = GetWindowThreadProcessId(hWnd, out dummy);
        uint curThread = GetCurrentThreadId();
        bool attachedFg = false, attachedTarget = false;
        try {
            if (fgThread != 0 && fgThread != curThread) attachedFg = AttachThreadInput(curThread, fgThread, true);
            if (targetThread != 0 && targetThread != curThread) attachedTarget = AttachThreadInput(curThread, targetThread, true);
            BringWindowToTop(hWnd);
            SetWindowPos(hWnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
            SetWindowPos(hWnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
            SetForegroundWindow(hWnd);
        } finally {
            if (attachedTarget) AttachThreadInput(curThread, targetThread, false);
            if (attachedFg) AttachThreadInput(curThread, fgThread, false);
        }
        for (int k = 0; k < 50; k++) {
            if (IsForeground(hWnd)) return true;
            Thread.Sleep(5);
        }
        return IsForeground(hWnd);
    }

    private static bool ForceForegroundWithAltUnlock(IntPtr hWnd) {
        keybd_event(0x12, 0, 0, UIntPtr.Zero);
        Thread.Sleep(30);
        keybd_event(0x12, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        Thread.Sleep(70);
        return ForceForeground(hWnd);
    }

    public static int FocusWindowByQuery(string query, bool maximize) {
        string q = (query ?? "").Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(q)) return 0;
        if (q.EndsWith(".exe")) q = q.Substring(0, q.Length - 4);
        IntPtr found = IntPtr.Zero;
        int bestScore = 0;
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            StringBuilder sb = new StringBuilder(512);
            GetWindowText(hWnd, sb, 512);
            string title = sb.ToString();
            if (string.IsNullOrWhiteSpace(title)) return true;
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            string procName = "";
            try { procName = Process.GetProcessById((int)pid).ProcessName; } catch { }
            string p = procName.ToLowerInvariant();
            string t = title.ToLowerInvariant();
            int score = 0;
            if (p == q) score = 100;
            else if ((q == "mspaint" && p == "paint") || (q == "paint" && p == "mspaint")) score = 100;
            else if (p.Contains(q)) score = 80;
            else if (t.StartsWith(q)) score = 70;
            else if (t.Contains(q)) score = 60;
            if (score > bestScore) {
                bestScore = score;
                found = hWnd;
            }
            return score < 100;
        }, IntPtr.Zero);

        if (found == IntPtr.Zero) return 0;
        if (IsIconic(found)) ShowWindow(found, 9);
        if (maximize) ShowWindow(found, 3);
        if (IsForeground(found)) return 1;
        if (ForceForeground(found)) return 1;
        if (ForceForegroundWithAltUnlock(found)) return 1;
        return IsForeground(found) ? 1 : 2;
    }

    public static string EscJson(string s) {
        if (string.IsNullOrEmpty(s)) return "";
        StringBuilder sb = new StringBuilder(s.Length + 8);
        for (int i = 0; i < s.Length; i++) {
            char c = s[i];
            if (c == '\\\\') sb.Append("\\\\\\\\");
            else if (c == '\\"') sb.Append("\\\\\\"");
            else if (c == '\\r' || c == '\\n' || c == '\\t') sb.Append(" ");
            else if (c < 0x20) sb.Append("\\\\u" + ((int)c).ToString("x4"));
            else if (char.IsHighSurrogate(c) && (i + 1 >= s.Length || !char.IsLowSurrogate(s[i + 1]))) sb.Append("\\\\uFFFD");
            else if (char.IsLowSurrogate(c) && (i == 0 || !char.IsHighSurrogate(s[i - 1]))) sb.Append("\\\\uFFFD");
            else sb.Append(c);
        }
        return sb.ToString();
    }

    public static string ListWindowsJson() {
        List<string> items = new List<string>();
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            StringBuilder sb = new StringBuilder(512);
            GetWindowText(hWnd, sb, 512);
            string title = sb.ToString().Trim();
            if (string.IsNullOrEmpty(title)) return true;
            RECT r;
            GetWindowRect(hWnd, out r);
            int w = Math.Max(0, r.Right - r.Left);
            int h = Math.Max(0, r.Bottom - r.Top);
            if (w < 40 && h < 40 && !IsIconic(hWnd)) return true;
            uint pid = 0;
            GetWindowThreadProcessId(hWnd, out pid);
            string procName = "";
            try { procName = Process.GetProcessById((int)pid).ProcessName; } catch {}
            string item = "{"
                + "\\"hwnd\\":" + hWnd.ToInt64() + ","
                + "\\"title\\":\\"" + EscJson(title) + "\\","
                + "\\"process\\":\\"" + EscJson(procName) + "\\","
                + "\\"pid\\":" + pid + ","
                + "\\"x\\":" + r.Left + ","
                + "\\"y\\":" + r.Top + ","
                + "\\"width\\":" + w + ","
                + "\\"height\\":" + h + ","
                + "\\"minimized\\":" + (IsIconic(hWnd) ? "true" : "false") + ","
                + "\\"focused\\":" + (GetForegroundWindow() == hWnd ? "true" : "false") + ","
                + "\\"maximized\\":" + (IsZoomed(hWnd) ? "true" : "false")
                + "}";
            items.Add(item);
            return items.Count < 40;
        }, IntPtr.Zero);
        return "[" + string.Join(",", items.ToArray()) + "]";
    }

    private static string CleanRole(ControlType ct) {
        if (ct == null) return "Control";
        string p = ct.ProgrammaticName ?? "Control";
        int dot = p.IndexOf('.');
        return dot >= 0 ? p.Substring(dot + 1) : p;
    }

    private static bool HasInvoke(AutomationElement el) {
        try { return el.GetCurrentPattern(InvokePattern.Pattern) != null; } catch { return false; }
    }

    private static bool TryValue(AutomationElement el, out string val, out bool readOnly) {
        val = null; readOnly = true;
        try {
            ValuePattern vp = el.GetCurrentPattern(ValuePattern.Pattern) as ValuePattern;
            if (vp == null) return false;
            val = vp.Current.Value ?? "";
            readOnly = vp.Current.IsReadOnly;
            return true;
        } catch { return false; }
    }

    private static string PatternsJson(AutomationElement el, bool enabled) {
        string val = null; bool ro = true;
        bool hasVal = TryValue(el, out val, out ro);
        return "\\"enabled\\":" + (enabled ? "true" : "false")
            + ",\\"invoke\\":" + (HasInvoke(el) ? "true" : "false")
            + ",\\"setValue\\":" + (hasVal ? "true" : "false")
            + ",\\"readOnly\\":" + (hasVal && ro ? "true" : "false");
    }

    private static string ElementJson(AutomationElement el, bool enabled) {
        string name = (el.Current.Name ?? "").Trim();
        string role = CleanRole(el.Current.ControlType);
        Rect r = el.Current.BoundingRectangle;
        int rx = (int)Math.Round(r.Left);
        int ry = (int)Math.Round(r.Top);
        int rw = (int)Math.Round(r.Width);
        int rh = (int)Math.Round(r.Height);
        if (name.Length > 80) name = name.Substring(0, 80);
        return "{\\"role\\":\\"" + EscJson(role) + "\\",\\"name\\":\\"" + EscJson(name) + "\\","
            + "\\"cx\\":" + (rx + rw / 2) + ",\\"cy\\":" + (ry + rh / 2) + ","
            + "\\"x\\":" + rx + ",\\"y\\":" + ry + ",\\"width\\":" + rw + ",\\"height\\":" + rh + ","
            + PatternsJson(el, enabled) + ",\\"offscreen\\":" + (el.Current.IsOffscreen ? "true" : "false") + "}";
    }

    private static int NameScore(string nl, string q) {
        if (nl == q) return 100;
        if (nl.StartsWith(q)) return 85;
        if (nl.Contains(q)) return 70;
        if (q.Contains(nl) && nl.Length >= 3) return 55;
        return 0;
    }

    private static AutomationElement FindBestByNameEx(string query, bool includeDisabled, out int matchCount, out bool bestEnabled) {
        matchCount = 0; bestEnabled = false;
        string q = (query ?? "").Trim().ToLowerInvariant();
        if (q.Length == 0) return null;
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return null;
        AutomationElement win = AutomationElement.FromHandle(fg);
        if (win == null) return null;
        CacheRequest cache = new CacheRequest();
        cache.Add(AutomationElement.NameProperty);
        cache.Add(AutomationElement.ControlTypeProperty);
        cache.Add(AutomationElement.BoundingRectangleProperty);
        cache.Add(AutomationElement.IsOffscreenProperty);
        cache.Add(AutomationElement.IsEnabledProperty);
        cache.TreeScope = TreeScope.Element | TreeScope.Descendants;
        Condition cond = new OrCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Hyperlink),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ComboBox),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.CheckBox),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.RadioButton),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Slider),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Spinner)
        );
        int vx = VirtualScreenX();
        int vy = VirtualScreenY();
        int vw = VirtualScreenWidth();
        int vh = VirtualScreenHeight();
        AutomationElement best = null;
        int bestScore = 0;
        using (cache.Activate()) {
            AutomationElementCollection els = win.FindAll(TreeScope.Descendants, cond);
            if (els == null) return null;
            foreach (AutomationElement el in els) {
                try {
                    if (el.Cached.IsOffscreen) continue;
                    bool enabled = el.Cached.IsEnabled;
                    if (!includeDisabled && !enabled) continue;
                    string name = (el.Cached.Name ?? "").Trim();
                    if (name.Length == 0) continue;
                    Rect r = el.Cached.BoundingRectangle;
                    if (r.IsEmpty || double.IsInfinity(r.Left) || r.Width < 6 || r.Height < 6) continue;
                    int cx = (int)Math.Round(r.Left) + (int)Math.Round(r.Width) / 2;
                    int cy = (int)Math.Round(r.Top) + (int)Math.Round(r.Height) / 2;
                    if (cx < vx || cy < vy || cx >= vx + vw || cy >= vy + vh) continue;
                    string nl = name.ToLowerInvariant();
                    int score = NameScore(nl, q);
                    if (score == 0) continue;
                    if (CleanRole(el.Cached.ControlType) != "Text") score += 5;
                    if (score > bestScore) { bestScore = score; best = el; bestEnabled = enabled; matchCount = 1; }
                    else if (score == bestScore && best != null) {
                        Rect br = best.Cached.BoundingRectangle;
                        int bcx = (int)Math.Round(br.Left) + (int)Math.Round(br.Width) / 2;
                        int bcy = (int)Math.Round(br.Top) + (int)Math.Round(br.Height) / 2;
                        int bw = (int)Math.Round(br.Width);
                        int bh = (int)Math.Round(br.Height);
                        int ew = (int)Math.Round(r.Width);
                        int eh = (int)Math.Round(r.Height);
                        if (Math.Abs(bcx - cx) > 8 || Math.Abs(bcy - cy) > 8 || Math.Abs(bw - ew) > 4 || Math.Abs(bh - eh) > 4) matchCount++;
                    }
                } catch { continue; }
            }
        }
        return best;
    }

    public static string Bounded(Func<string> fn, int timeoutMs) {
        string result = null;
        System.Threading.Thread th = new System.Threading.Thread(() => {
            try { result = fn(); } catch { }
        });
        th.IsBackground = true;
        th.Start();
        if (!th.Join(timeoutMs)) return null;
        return result;
    }

    public static string FastHitTestJson(int x, int y) {
        IntPtr hwnd = WindowFromPoint(new POINT { X = x, Y = y });
        if (hwnd == IntPtr.Zero) return "null";
        StringBuilder cls = new StringBuilder(256);
        StringBuilder txt = new StringBuilder(512);
        GetClassName(hwnd, cls, cls.Capacity);
        GetWindowText(hwnd, txt, txt.Capacity);
        RECT r;
        GetWindowRect(hwnd, out r);
        string name = txt.ToString().Trim();
        if (name.Length > 240) name = name.Substring(0, 240);
        return "{\\\"role\\\":\\\"" + EscJson(cls.ToString()) + "\\\",\\\"name\\\":\\\"" + EscJson(name) + "\\\",\\\"cx\\\":" + x + ",\\\"cy\\\":" + y + ",\\\"x\\\":" + r.Left + ",\\\"y\\\":" + r.Top + ",\\\"width\\\":" + (r.Right-r.Left) + ",\\\"height\\\":" + (r.Bottom-r.Top) + "}";
    }

    public static string InspectUiJson(int maxItems, bool useRegion, int r1x, int r1y, int r2x, int r2y) {
        try {
            IntPtr fg = GetForegroundWindow();
            if (fg == IntPtr.Zero) return "[]";
            AutomationElement win = AutomationElement.FromHandle(fg);
            if (win == null) return "[]";

            CacheRequest cache = new CacheRequest();
            cache.Add(AutomationElement.NameProperty);
            cache.Add(AutomationElement.ControlTypeProperty);
            cache.Add(AutomationElement.BoundingRectangleProperty);
            cache.Add(AutomationElement.IsOffscreenProperty);
            cache.Add(AutomationElement.IsEnabledProperty);
            cache.TreeScope = TreeScope.Element | TreeScope.Descendants;

            Condition cond = new OrCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Hyperlink),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ComboBox),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.CheckBox),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.RadioButton)
            );

            int vx = VirtualScreenX();
            int vy = VirtualScreenY();
            int vw = VirtualScreenWidth();
            int vh = VirtualScreenHeight();
            List<string> items = new List<string>();
            HashSet<string> seen = new HashSet<string>();
            int seq = 0;

            using (cache.Activate()) {
                AutomationElementCollection els = win.FindAll(TreeScope.Descendants, cond);
                if (els == null) return "[]";
                foreach (AutomationElement el in els) {
                    if (items.Count >= maxItems) break;
                    try {
                        if (el.Cached.IsOffscreen) continue;
                        Rect r = el.Cached.BoundingRectangle;
                        if (r.IsEmpty || double.IsInfinity(r.Left) || r.Width < 8 || r.Height < 8) continue;
                        int rx = (int)Math.Round(r.Left);
                        int ry = (int)Math.Round(r.Top);
                        int rw = (int)Math.Round(r.Width);
                        int rh = (int)Math.Round(r.Height);
                        int cx = rx + rw / 2;
                        int cy = ry + rh / 2;
                        if (cx < vx || cy < vy || cx >= vx + vw || cy >= vy + vh) continue;
                        if (useRegion && (cx < r1x || cx > r2x || cy < r1y || cy > r2y)) continue;
                        string name = (el.Cached.Name ?? "").Trim();
                        string role = CleanRole(el.Cached.ControlType);
                        if (string.IsNullOrEmpty(name) && role != "Edit") continue;
                        if (name.Length > 80) name = name.Substring(0, 80);
                        string dedup = role + "|" + name + "|" + (cx / 8) + "," + (cy / 8);
                        if (seen.Contains(dedup)) continue;
                        seen.Add(dedup);
                        seq++;
                        items.Add("{"
                            + "\\"id\\":" + seq + ","
                            + "\\"role\\":\\"" + EscJson(role) + "\\","
                            + "\\"name\\":\\"" + EscJson(name) + "\\","
                            + "\\"cx\\":" + cx + ","
                            + "\\"cy\\":" + cy + ","
                            + "\\"x\\":" + rx + ","
                            + "\\"y\\":" + ry + ","
                            + "\\"width\\":" + rw + ","
                            + "\\"height\\":" + rh + ","
                            + PatternsJson(el, el.Cached.IsEnabled)
                            + "}");
                    } catch { continue; }
                }
            }
            return "[" + string.Join(",", items.ToArray()) + "]";
        } catch {
            return "[]";
        }
    }

    public static string InspectUiBounded(int maxItems, int timeoutMs, bool useRegion, int r1x, int r1y, int r2x, int r2y) {
        return Bounded(() => InspectUiJson(maxItems, useRegion, r1x, r1y, r2x, r2y), timeoutMs) ?? "[]";
    }

    public static string FindTargetJson(string query) {
        string q = (query ?? "").Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(q)) return "null";
        try {
            IntPtr fg = GetForegroundWindow();
            if (fg == IntPtr.Zero) return "null";
            AutomationElement win = AutomationElement.FromHandle(fg);
            if (win == null) return "null";

            CacheRequest cache = new CacheRequest();
            cache.Add(AutomationElement.NameProperty);
            cache.Add(AutomationElement.ControlTypeProperty);
            cache.Add(AutomationElement.BoundingRectangleProperty);
            cache.Add(AutomationElement.IsOffscreenProperty);
            cache.Add(AutomationElement.IsEnabledProperty);
            cache.TreeScope = TreeScope.Element | TreeScope.Descendants;

            Condition cond = new OrCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Hyperlink),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ComboBox),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.CheckBox),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.RadioButton),
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text)
            );

            int vx = VirtualScreenX();
            int vy = VirtualScreenY();
            int vw = VirtualScreenWidth();
            int vh = VirtualScreenHeight();
            int bestScore = 0;
            string bestJson = "null";

            using (cache.Activate()) {
                AutomationElementCollection els = win.FindAll(TreeScope.Descendants, cond);
                if (els == null) return "null";
                foreach (AutomationElement el in els) {
                    try {
                        if (el.Cached.IsOffscreen || !el.Cached.IsEnabled) continue;
                        string name = (el.Cached.Name ?? "").Trim();
                        if (string.IsNullOrEmpty(name)) continue;
                        Rect r = el.Cached.BoundingRectangle;
                        if (r.IsEmpty || double.IsInfinity(r.Left) || r.Width < 6 || r.Height < 6) continue;
                        int rx = (int)Math.Round(r.Left);
                        int ry = (int)Math.Round(r.Top);
                        int rw = (int)Math.Round(r.Width);
                        int rh = (int)Math.Round(r.Height);
                        int cx = rx + rw / 2;
                        int cy = ry + rh / 2;
                        if (cx < vx || cy < vy || cx >= vx + vw || cy >= vy + vh) continue;

                        string nl = name.ToLowerInvariant();
                        int score = 0;
                        if (nl == q) score = 100;
                        else if (nl.StartsWith(q)) score = 85;
                        else if (nl.Contains(q)) score = 70;
                        else if (q.Contains(nl) && nl.Length >= 3) score = 55;
                        if (score == 0) continue;

                        string role = CleanRole(el.Cached.ControlType);
                        if (role != "Text") score += 5;

                        if (score > bestScore) {
                            bestScore = score;
                            bestJson = "{"
                                + "\\"role\\":\\"" + EscJson(role) + "\\","
                                + "\\"name\\":\\"" + EscJson(name.Length > 80 ? name.Substring(0, 80) : name) + "\\","
                                + "\\"cx\\":" + cx + ","
                                + "\\"cy\\":" + cy + ","
                                + "\\"x\\":" + rx + ","
                                + "\\"y\\":" + ry + ","
                                + "\\"width\\":" + rw + ","
                                + "\\"height\\":" + rh + ","
                                + PatternsJson(el, el.Cached.IsEnabled)
                                + "}";
                        }
                    } catch { continue; }
                }
            }
            return bestJson;
        } catch {
            return "null";
        }
    }

    public static string FindTargetBounded(string query, int timeoutMs) {
        return Bounded(() => FindTargetJson(query), timeoutMs) ?? "null";
    }

    private static volatile bool directBusy = false;

    public static string ElementStateJson(string query, int expectedX, int expectedY) {
        try {
            int matches; bool enabled;
            AutomationElement el = FindBestByNameEx(query, true, out matches, out enabled);
            if (el == null) return "{\\"found\\":false,\\"matches\\":0}";
            string elJson = ElementJson(el, enabled);
            if (CenterMoved(el, expectedX, expectedY)) return "{\\"found\\":true,\\"stale\\":true,\\"matches\\":" + matches + ",\\"element\\":" + elJson + "}";
            return "{\\"found\\":true,\\"matches\\":" + matches + ",\\"element\\":" + elJson + "}";
        } catch {
            return "{\\"found\\":false,\\"matches\\":0}";
        }
    }

    public static string ElementStateBounded(string query, int expectedX, int expectedY, int timeoutMs) {
        return Bounded(() => ElementStateJson(query, expectedX, expectedY), timeoutMs) ?? "{\\"status\\":\\"timeout\\"}";
    }

    private static bool CenterMoved(AutomationElement el, int expectedX, int expectedY) {
        if (expectedX < 0 || expectedY < 0) return false;
        Rect r = el.Current.BoundingRectangle;
        int cx = (int)Math.Round(r.Left) + (int)Math.Round(r.Width) / 2;
        int cy = (int)Math.Round(r.Top) + (int)Math.Round(r.Height) / 2;
        return Math.Abs(cx - expectedX) > 8 || Math.Abs(cy - expectedY) > 8;
    }

    public static string InvokeTargetJson(string query, int expectedX, int expectedY) {
        try {
            int matches; bool enabled;
            AutomationElement el = FindBestByNameEx(query, true, out matches, out enabled);
            if (el == null) return "{\\"status\\":\\"notfound\\"}";
            string elJson = ElementJson(el, enabled);
            if (matches > 1) return "{\\"status\\":\\"ambiguous\\",\\"matches\\":" + matches + ",\\"element\\":" + elJson + "}";
            if (!enabled) return "{\\"status\\":\\"disabled\\",\\"element\\":" + elJson + "}";
            if (CenterMoved(el, expectedX, expectedY)) return "{\\"status\\":\\"stale\\",\\"element\\":" + elJson + "}";
            InvokePattern ip = null;
            try { ip = el.GetCurrentPattern(InvokePattern.Pattern) as InvokePattern; } catch { ip = null; }
            if (ip == null) return "{\\"status\\":\\"unsupported\\",\\"element\\":" + elJson + "}";
            string fgBefore = ActiveWindowTitle();
            ip.Invoke();
            Thread.Sleep(250);
            string fgAfter = ActiveWindowTitle();
            return "{\\"status\\":\\"invoked\\",\\"element\\":" + elJson
                + ",\\"fgBefore\\":\\"" + EscJson(fgBefore) + "\\",\\"fgAfter\\":\\"" + EscJson(fgAfter) + "\\"}";
        } catch (Exception ex) {
            return "{\\"status\\":\\"error\\",\\"error\\":\\"" + EscJson(ex.Message) + "\\"}";
        }
    }

    public static string InvokeTargetBounded(string query, int expectedX, int expectedY, int timeoutMs) {
        if (directBusy) return "{\\"status\\":\\"busy\\"}";
        directBusy = true;
        try {
            string boundedResult = Bounded(() => {
                try { return InvokeTargetJson(query, expectedX, expectedY); }
                finally { directBusy = false; }
            }, timeoutMs);
            if (boundedResult == null) { directBusy = false; return "{\\"status\\":\\"timeout\\"}"; }
            return boundedResult;
        } catch {
            directBusy = false;
            return "{\\"status\\":\\"timeout\\"}";
        }
    }

    public static string SetValueTargetJson(string query, string text, int expectedX, int expectedY) {
        try {
            int matches; bool enabled;
            AutomationElement el = FindBestByNameEx(query, true, out matches, out enabled);
            if (el == null) return "{\\"status\\":\\"notfound\\"}";
            string elJson = ElementJson(el, enabled);
            if (matches > 1) return "{\\"status\\":\\"ambiguous\\",\\"matches\\":" + matches + ",\\"element\\":" + elJson + "}";
            if (!enabled) return "{\\"status\\":\\"disabled\\",\\"element\\":" + elJson + "}";
            if (CenterMoved(el, expectedX, expectedY)) return "{\\"status\\":\\"stale\\",\\"element\\":" + elJson + "}";
            ValuePattern vp = null;
            try { vp = el.GetCurrentPattern(ValuePattern.Pattern) as ValuePattern; } catch { vp = null; }
            if (vp == null) return "{\\"status\\":\\"unsupported\\",\\"element\\":" + elJson + "}";
            bool ro = false;
            try { ro = vp.Current.IsReadOnly; } catch { ro = true; }
            if (ro) return "{\\"status\\":\\"readonly\\",\\"element\\":" + elJson + "}";
            string fgBefore = ActiveWindowTitle();
            vp.SetValue(text ?? "");
            Thread.Sleep(40);
            string readBack = null;
            try {
                int m2; bool en2;
                AutomationElement post = FindBestByNameEx(query, true, out m2, out en2);
                if (post != null) {
                    ValuePattern vp2 = post.GetCurrentPattern(ValuePattern.Pattern) as ValuePattern;
                    if (vp2 != null) readBack = vp2.Current.Value ?? "";
                }
            } catch { }
            string fgAfter = ActiveWindowTitle();
            bool verified = readBack != null && readBack == (text ?? "");
            string rbJson = readBack == null ? "null" : "\\"" + EscJson(readBack.Length > 200 ? readBack.Substring(0, 200) : readBack) + "\\"";
            return "{\\"status\\":\\"set\\",\\"element\\":" + elJson + ",\\"readBack\\":" + rbJson
                + ",\\"verified\\":" + (verified ? "true" : "false")
                + ",\\"fgBefore\\":\\"" + EscJson(fgBefore) + "\\",\\"fgAfter\\":\\"" + EscJson(fgAfter) + "\\"}";
        } catch (Exception ex) {
            return "{\\"status\\":\\"error\\",\\"error\\":\\"" + EscJson(ex.Message) + "\\"}";
        }
    }

    public static string SetValueTargetBounded(string query, string text, int expectedX, int expectedY, int timeoutMs) {
        if (directBusy) return "{\\"status\\":\\"busy\\"}";
        directBusy = true;
        try {
            string boundedResult = Bounded(() => {
                try { return SetValueTargetJson(query, text, expectedX, expectedY); }
                finally { directBusy = false; }
            }, timeoutMs);
            if (boundedResult == null) { directBusy = false; return "{\\"status\\":\\"timeout\\"}"; }
            return boundedResult;
        } catch {
            directBusy = false;
            return "{\\"status\\":\\"timeout\\"}";
        }
    }

    public static string FocusTargetJson(string query) {
        try {
            AutomationElement el = FindBestByName(query);
            if (el == null) return "null";
            string name = (el.Current.Name ?? "").Trim();
            string role = CleanRole(el.Current.ControlType);
            Rect r = el.Current.BoundingRectangle;
            bool focused = false;
            try { el.SetFocus(); focused = true; } catch { focused = false; }
            Thread.Sleep(25);
            int rx = (int)Math.Round(r.Left);
            int ry = (int)Math.Round(r.Top);
            int rw = (int)Math.Round(r.Width);
            int rh = (int)Math.Round(r.Height);
            return "{"
                + "\\"role\\":\\"" + EscJson(role) + "\\","
                + "\\"name\\":\\"" + EscJson(name.Length > 80 ? name.Substring(0, 80) : name) + "\\","
                + "\\"cx\\":" + (rx + rw / 2) + ","
                + "\\"cy\\":" + (ry + rh / 2) + ","
                + "\\"x\\":" + rx + ","
                + "\\"y\\":" + ry + ","
                + "\\"width\\":" + rw + ","
                + "\\"height\\":" + rh + ","
                + "\\"focused\\":" + (focused ? "true" : "false")
                + "}";
        } catch {
            return "null";
        }
    }

    public static string FocusTargetBounded(string query, int timeoutMs) {
        return Bounded(() => FocusTargetJson(query), timeoutMs) ?? "null";
    }

    public static string EnsureNoDialogJson() {
        try {
            IntPtr fg = GetForegroundWindow();
            StringBuilder cls = new StringBuilder(256);
            GetClassName(fg, cls, 256);
            bool dialog = cls.ToString() == "#32770";
            return "{\\"dialog\\":" + (dialog ? "true" : "false") + ",\\"window\\":\\"" + EscJson(ActiveWindowTitle()) + "\\"}";
        } catch {
            return "{\\"dialog\\":false,\\"window\\":\\"\\"}";
        }
    }

    private static AutomationElement FindBestByName(string query) {
        string q = (query ?? "").Trim().ToLowerInvariant();
        if (q.Length == 0) return null;
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return null;
        AutomationElement win = AutomationElement.FromHandle(fg);
        if (win == null) return null;

        CacheRequest cache = new CacheRequest();
        cache.Add(AutomationElement.NameProperty);
        cache.Add(AutomationElement.ControlTypeProperty);
        cache.Add(AutomationElement.BoundingRectangleProperty);
        cache.Add(AutomationElement.IsOffscreenProperty);
        cache.Add(AutomationElement.IsEnabledProperty);
        cache.TreeScope = TreeScope.Element | TreeScope.Descendants;

        Condition cond = new OrCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Hyperlink),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ComboBox),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.CheckBox),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.RadioButton),
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text)
        );

        int vx = VirtualScreenX();
        int vy = VirtualScreenY();
        int vw = VirtualScreenWidth();
        int vh = VirtualScreenHeight();
        AutomationElement best = null;
        int bestScore = 0;

        using (cache.Activate()) {
            AutomationElementCollection els = win.FindAll(TreeScope.Descendants, cond);
            if (els == null) return null;
            foreach (AutomationElement el in els) {
                try {
                    if (el.Cached.IsOffscreen || !el.Cached.IsEnabled) continue;
                    string name = (el.Cached.Name ?? "").Trim();
                    if (name.Length == 0) continue;
                    Rect r = el.Cached.BoundingRectangle;
                    if (r.IsEmpty || double.IsInfinity(r.Left) || r.Width < 6 || r.Height < 6) continue;
                    int cx = (int)Math.Round(r.Left) + (int)Math.Round(r.Width) / 2;
                    int cy = (int)Math.Round(r.Top) + (int)Math.Round(r.Height) / 2;
                    if (cx < vx || cy < vy || cx >= vx + vw || cy >= vy + vh) continue;
                    string nl = name.ToLowerInvariant();
                    int score = 0;
                    if (nl == q) score = 100;
                    else if (nl.StartsWith(q)) score = 85;
                    else if (nl.Contains(q)) score = 70;
                    else if (q.Contains(nl) && nl.Length >= 3) score = 55;
                    if (score == 0) continue;
                    if (CleanRole(el.Cached.ControlType) != "Text") score += 5;
                    if (score > bestScore) { bestScore = score; best = el; }
                } catch { continue; }
            }
        }
        return best;
    }

    private static AutomationElement RootFromHwnd(long hwnd) {
        try { return AutomationElement.FromHandle(new IntPtr(hwnd)); } catch { return null; }
    }

    private static string ClassNameOf(IntPtr hWnd) {
        StringBuilder sb = new StringBuilder(512);
        GetClassName(hWnd, sb, 512);
        return sb.ToString();
    }

    private static string WindowTitleOf(IntPtr hWnd) {
        StringBuilder sb = new StringBuilder(512);
        GetWindowText(hWnd, sb, 512);
        return sb.ToString();
    }

    public static string WindowContextJson(long hwnd) {
        IntPtr h = new IntPtr(hwnd);
        uint pid = 0;
        GetWindowThreadProcessId(h, out pid);
        RECT r;
        GetWindowRect(h, out r);
        return "{\\"hwnd\\":" + hwnd
            + ",\\"pid\\":" + pid
            + ",\\"title\\":\\"" + EscJson(WindowTitleOf(h)) + "\\""
            + ",\\"className\\":\\"" + EscJson(ClassNameOf(h)) + "\\""
            + ",\\"x\\":" + r.Left + ",\\"y\\":" + r.Top
            + ",\\"width\\":" + Math.Max(0, r.Right - r.Left) + ",\\"height\\":" + Math.Max(0, r.Bottom - r.Top) + ""
            + ",\\"minimized\\":" + (IsIconic(h) ? "true" : "false")
            + ",\\"visible\\":" + (IsWindowVisible(h) ? "true" : "false")
            + ",\\"focused\\":" + (GetForegroundWindow() == h ? "true" : "false") + "}";
    }

    public static string ActivateWindowHwndJson(long hwnd) {
        IntPtr h = new IntPtr(hwnd);
        long previous = GetForegroundWindow().ToInt64();
        if (IsIconic(h)) ShowWindow(h, 9);
        bool focused = IsForeground(h) || ForceForeground(h) || ForceForegroundWithAltUnlock(h);
        return "{\\"previousHwnd\\":" + previous + ",\\"focused\\":" + (focused ? "true" : "false") + "}";
    }

    public static string RestoreForegroundJson(long hwnd) {
        if (hwnd > 0) ForceForeground(new IntPtr(hwnd));
        return "{\\"ok\\":true}";
    }

    public static string SetWindowFrameJson(long hwnd, int x, int y, int width, int height) {
        IntPtr h = new IntPtr(hwnd);
        RECT existing;
        if (!GetWindowRect(h, out existing)) return "{\\"ok\\":false,\\"error\\":\\"window_gone\\"}";
        if (IsIconic(h)) ShowWindow(h, 9);
        bool placed = SetWindowPos(h, IntPtr.Zero, x, y, width, height, SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW);
        string ctxJson = WindowContextJson(hwnd);
        return "{\\"ok\\":" + (placed ? "true" : "false") + ",\\"context\\":" + ctxJson + "}";
    }

    public static string FocusWindowByHwndJson(long hwnd, bool maximize) {
        IntPtr h = new IntPtr(hwnd);
        if (IsIconic(h)) ShowWindow(h, 9);
        if (maximize) ShowWindow(h, 3);
        bool focused = IsForeground(h) || ForceForeground(h) || ForceForegroundWithAltUnlock(h);
        string q = ((char)34).ToString();
        string ctxJson = WindowContextJson(hwnd);
        if (focused) ctxJson = ctxJson.Replace(q + "focused" + q + ":false", q + "focused" + q + ":true");
        return ctxJson;
    }

    public static string ClassifyWindowJson(long hwnd, string kind) {
        string cls = ClassNameOf(new IntPtr(hwnd));
        string host = "unknown";
        string delivery = "deliverable";
        bool hasChromiumChild = false;
        try {
            EnumChildWindows(new IntPtr(hwnd), (child, lParam) => {
                if (ClassNameOf(child).IndexOf("Chrome_WidgetWin", StringComparison.OrdinalIgnoreCase) >= 0) hasChromiumChild = true;
                return true;
            }, IntPtr.Zero);
        } catch { }
        if (cls.IndexOf("Chrome_WidgetWin", StringComparison.OrdinalIgnoreCase) >= 0) host = "chromium";
        else if (cls == "WinuiWindow" || cls.IndexOf("DesktopWindowXamlSource", StringComparison.OrdinalIgnoreCase) >= 0 || cls.IndexOf("Windows.UI.Core.CoreWindow", StringComparison.OrdinalIgnoreCase) >= 0) { host = "winui3_exempt"; delivery = "dropped"; }
        else if (cls.StartsWith("HwndWrapper")) host = hasChromiumChild ? "embedded_chromium_wpf" : "wpf";
        else if (cls.StartsWith("T") && (cls.IndexOf("Application", StringComparison.OrdinalIgnoreCase) >= 0 || cls.IndexOf("Form", StringComparison.OrdinalIgnoreCase) >= 0 || cls.IndexOf("WinControl", StringComparison.OrdinalIgnoreCase) >= 0)) host = "vcl";
        return "{\\"host\\":\\"" + host + "\\",\\"delivery\\":\\"" + delivery + "\\",\\"className\\":\\"" + EscJson(cls) + "\\"}";
    }

    private static string ElementActionsJson(AutomationElement el, out bool hasMenu) {
        hasMenu = false;
        List<string> acts = new List<string>();
        try { if (el.GetCurrentPattern(InvokePattern.Pattern) != null) acts.Add("AXPress"); } catch { }
        try { if (el.GetCurrentPattern(TogglePattern.Pattern) != null) acts.Add("AXToggle"); } catch { }
        try { if (el.GetCurrentPattern(SelectionItemPattern.Pattern) != null) acts.Add("AXSelect"); } catch { }
        try { if (el.GetCurrentPattern(ExpandCollapsePattern.Pattern) != null) { acts.Add("AXExpand"); hasMenu = true; } } catch { }
        try { if (el.GetCurrentPattern(ScrollItemPattern.Pattern) != null) acts.Add("AXScroll"); } catch { }
        try { if (el.GetCurrentPattern(TextPattern.Pattern) != null) acts.Add("AXSelectText"); } catch { }
        return "[" + string.Join(",", acts.ConvertAll(a => "\\"" + a + "\\"").ToArray()) + "]";
    }

    private static string ElementFullJson(AutomationElement el, int depth) {
        string name = (el.Current.Name ?? "").Trim();
        if (name.Length > 120) name = name.Substring(0, 120);
        string role = CleanRole(el.Current.ControlType);
        Rect r = el.Current.BoundingRectangle;
        int rx = (int)Math.Round(r.Left);
        int ry = (int)Math.Round(r.Top);
        int rw = (int)Math.Round(r.Width);
        int rh = (int)Math.Round(r.Height);
        bool enabled = el.Current.IsEnabled;
        bool focused = false;
        try { focused = el.Current.HasKeyboardFocus; } catch { }
        bool hasMenu;
        string actions = ElementActionsJson(el, out hasMenu);
        string val = null; bool ro = true;
        bool hasVal = TryValue(el, out val, out ro);
        if (!hasVal) {
            try {
                TextPattern tp = el.GetCurrentPattern(TextPattern.Pattern) as TextPattern;
                if (tp != null) { val = tp.DocumentRange.GetText(800); hasVal = val != null; ro = false; }
            } catch { }
        }
        if (val != null && val.Length > 400) val = val.Substring(0, 400);
        bool editable = hasVal && !ro;
        return "{\\"role\\":\\"" + EscJson(role) + "\\",\\"name\\":\\"" + EscJson(name) + "\\","
            + "\\"value\\":" + (hasVal ? "\\"" + EscJson(val ?? "") + "\\"" : "null") + ","
            + "\\"depth\\":" + depth + ","
            + "\\"cx\\":" + (rx + rw / 2) + ",\\"cy\\":" + (ry + rh / 2) + ","
            + "\\"x\\":" + rx + ",\\"y\\":" + ry + ",\\"width\\":" + rw + ",\\"height\\":" + rh + ","
            + "\\"enabled\\":" + (enabled ? "true" : "false") + ","
            + "\\"focused\\":" + (focused ? "true" : "false") + ","
            + "\\"editable\\":" + (editable ? "true" : "false") + ","
            + "\\"hasMenu\\":" + (hasMenu ? "true" : "false") + ","
            + "\\"actions\\":" + actions + ","
            + "\\"offscreen\\":" + (el.Current.IsOffscreen ? "true" : "false") + ","
            + PatternsJson(el, enabled) + "}";
    }

    private static void WalkTree(AutomationElement el, int depth, List<string> items, int maxItems, int vx, int vy, int vw, int vh) {
        if (items.Count >= maxItems) return;
        if (depth > 100) return;
        try {
            if (!el.Current.IsOffscreen) {
                Rect r = el.Current.BoundingRectangle;
                if (!r.IsEmpty && !double.IsInfinity(r.Left) && r.Width >= 2 && r.Height >= 2) {
                    int cx = (int)Math.Round(r.Left) + (int)Math.Round(r.Width) / 2;
                    int cy = (int)Math.Round(r.Top) + (int)Math.Round(r.Height) / 2;
                    if (cx >= vx && cy >= vy && cx < vx + vw && cy < vy + vh) items.Add(ElementFullJson(el, depth));
                }
            }
        } catch { }
        AutomationElement child = null;
        try { child = TreeWalker.ControlViewWalker.GetFirstChild(el); } catch { child = null; }
        int guard = 0;
        while (child != null && items.Count < maxItems && guard < 4000) {
            guard++;
            WalkTree(child, depth + 1, items, maxItems, vx, vy, vw, vh);
            try { child = TreeWalker.ControlViewWalker.GetNextSibling(child); } catch { break; }
        }
    }

    public static string CaptureTreeJson(long hwnd, int maxItems) {
        try {
            AutomationElement root = RootFromHwnd(hwnd);
            if (root == null) return "[]";
            List<string> items = new List<string>();
            WalkTree(root, 0, items, Math.Max(1, Math.Min(6000, maxItems)), VirtualScreenX(), VirtualScreenY(), VirtualScreenWidth(), VirtualScreenHeight());
            return "[" + string.Join(",", items.ToArray()) + "]";
        } catch { return "[]"; }
    }

    public static string CaptureTreeBounded(long hwnd, int maxItems, int timeoutMs) {
        return Bounded(() => CaptureTreeJson(hwnd, maxItems), timeoutMs) ?? "[]";
    }

    private static AutomationElement FindBySignature(long hwnd, string role, string name, int cx, int cy, out int matches) {
        matches = 0;
        AutomationElement root = RootFromHwnd(hwnd);
        if (root == null) return null;
        AutomationElement best = null;
        List<AutomationElement> stack = new List<AutomationElement>();
        stack.Add(root);
        int guard = 0;
        while (stack.Count > 0 && guard < 8000) {
            guard++;
            AutomationElement el = stack[stack.Count - 1];
            stack.RemoveAt(stack.Count - 1);
            try {
                AutomationElementCollection kids = el.FindAll(TreeScope.Children, Condition.TrueCondition);
                for (int i = kids.Count - 1; i >= 0; i--) stack.Add(kids[i]);
            } catch { }
            try {
                if (el.Current.IsOffscreen) continue;
                Rect r = el.Current.BoundingRectangle;
                if (r.IsEmpty || double.IsInfinity(r.Left)) continue;
                int ecx = (int)Math.Round(r.Left) + (int)Math.Round(r.Width) / 2;
                int ecy = (int)Math.Round(r.Top) + (int)Math.Round(r.Height) / 2;
                string ename = (el.Current.Name ?? "").Trim();
                string erole = CleanRole(el.Current.ControlType);
                bool roleOk = string.IsNullOrEmpty(role) || string.Equals(erole, role, StringComparison.OrdinalIgnoreCase);
                bool nameOk = string.IsNullOrEmpty(name) || string.Equals(ename, name, StringComparison.OrdinalIgnoreCase);
                if (roleOk && nameOk && Math.Abs(ecx - cx) <= 8 && Math.Abs(ecy - cy) <= 8) {
                    matches++;
                    if (best == null) best = el;
                }
            } catch { }
        }
        return best;
    }

    [ComImport]
    [Guid("618736E0-3C3D-11CF-810C-00AA00389B71")]
    [InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
    private interface NtIAccessible {
        void get_accParent(out object ppdispParent);
        void get_accChildCount(out int pcountChildren);
        void get_accChild(object varChild, out object ppdispChild);
        string get_accName(object varChild);
        void get_accValue(object varChild, out string pszValue);
        void get_accDescription(object varChild, out string pszAccDesc);
        void get_accRole(object varChild, out object pvarRole);
        void get_accState(object varChild, out object pvarState);
        void get_accHelp(object varChild, out string pszHelp);
        void get_accHelpTopic(object varChild, out int plHelpTopic);
        void accSelection(out object ppdispChildren);
        void accDoDefaultAction(object varChild);
        void accSelect(int flagsSelect, object varChild);
        void accLocation(out int pxLeft, out int pyTop, out int pcxWidth, out int pcyHeight, object varChild);
        void accNext(int dirNext, object varChild, out object ppdispNext);
        void accNavigate(int navDir, object varChild, out object ppdispNav);
        object accHitTest(int xLeft, int yTop);
    }

    [DllImport("oleacc.dll", PreserveSig = true)]
    private static extern int AccessibleObjectFromWindow(IntPtr hWnd, uint dwObjectID, ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppvObject);

    private static bool TryLegacyDefaultAction(long hwnd, int cx, int cy, AutomationElement el) {
        try {
            string wantName = (el.Current.Name ?? "").Trim();
            if (string.IsNullOrEmpty(wantName)) return false;
            Guid iid = new Guid("618736E0-3C3D-11CF-810C-00AA00389B71");
            object pvObject;
            if (AccessibleObjectFromWindow(new IntPtr(hwnd), 0xFFFFFFFC, ref iid, out pvObject) != 0 || pvObject == null) return false;
            NtIAccessible acc = pvObject as NtIAccessible;
            if (acc == null) return false;
            object child = acc.accHitTest(cx, cy);
            if (child == null) return false;
            string gotName = null;
            try { gotName = acc.get_accName(child); } catch { gotName = null; }
            if (gotName == null || !string.Equals(gotName.Trim(), wantName, StringComparison.OrdinalIgnoreCase)) return false;
            acc.accDoDefaultAction(child);
            return true;
        } catch { return false; }
    }

    public static string PatternCallJson(long hwnd, string role, string name, int cx, int cy, string rung) {
        try {
            int matches;
            AutomationElement el = FindBySignature(hwnd, role, name, cx, cy, out matches);
            if (el == null) return "{\\"result\\":\\"notfound\\"}";
            if (matches > 1) return "{\\"result\\":\\"ambiguous\\",\\"matches\\":" + matches + "}";
            string elJson = ElementFullJson(el, 0);
            try {
                if (rung == "invoke") {
                    InvokePattern ip = el.GetCurrentPattern(InvokePattern.Pattern) as InvokePattern;
                    if (ip == null) return "{\\"result\\":\\"pattern_absent\\",\\"element\\":" + elJson + "}";
                    ip.Invoke();
                } else if (rung == "invoke_double") {
                    InvokePattern ip = el.GetCurrentPattern(InvokePattern.Pattern) as InvokePattern;
                    if (ip == null) return "{\\"result\\":\\"pattern_absent\\",\\"element\\":" + elJson + "}";
                    ip.Invoke(); Thread.Sleep(40); ip.Invoke();
                } else if (rung == "toggle") {
                    TogglePattern tp = el.GetCurrentPattern(TogglePattern.Pattern) as TogglePattern;
                    if (tp == null) return "{\\"result\\":\\"pattern_absent\\",\\"element\\":" + elJson + "}";
                    tp.Toggle();
                } else if (rung == "select") {
                    SelectionItemPattern sp = el.GetCurrentPattern(SelectionItemPattern.Pattern) as SelectionItemPattern;
                    if (sp == null) return "{\\"result\\":\\"pattern_absent\\",\\"element\\":" + elJson + "}";
                    sp.Select();
                } else if (rung == "expand") {
                    ExpandCollapsePattern ep = el.GetCurrentPattern(ExpandCollapsePattern.Pattern) as ExpandCollapsePattern;
                    if (ep == null) return "{\\"result\\":\\"pattern_absent\\",\\"element\\":" + elJson + "}";
                    ep.Expand();
                } else if (rung == "collapse") {
                    ExpandCollapsePattern ep = el.GetCurrentPattern(ExpandCollapsePattern.Pattern) as ExpandCollapsePattern;
                    if (ep == null) return "{\\"result\\":\\"pattern_absent\\",\\"element\\":" + elJson + "}";
                    ep.Collapse();
                } else if (rung == "legacy") {
                    if (!TryLegacyDefaultAction(hwnd, cx, cy, el)) return "{\\"result\\":\\"pattern_absent\\",\\"element\\":" + elJson + "}";
                } else {
                    return "{\\"result\\":\\"pattern_absent\\",\\"element\\":" + elJson + "}";
                }
            } catch {
                return "{\\"result\\":\\"error\\",\\"element\\":" + elJson + "}";
            }
            Thread.Sleep(60);
            return "{\\"result\\":\\"invoked\\",\\"element\\":" + elJson + "}";
        } catch {
            return "{\\"result\\":\\"error\\"}";
        }
    }

    public static string PatternCallBounded(long hwnd, string role, string name, int cx, int cy, string rung, int timeoutMs) {
        if (directBusy) return "{\\"result\\":\\"busy\\"}";
        directBusy = true;
        try {
            string boundedResult = Bounded(() => {
                try { return PatternCallJson(hwnd, role, name, cx, cy, rung); }
                finally { directBusy = false; }
            }, timeoutMs);
            if (boundedResult == null) { directBusy = false; return "{\\"result\\":\\"timeout\\"}"; }
            return boundedResult;
        } catch {
            directBusy = false;
            return "{\\"result\\":\\"timeout\\"}";
        }
    }

    public static string SelectTextElementJson(long hwnd, string role, string name, int cx, int cy, int start, int length, string text) {
        try {
            int matches;
            AutomationElement el = FindBySignature(hwnd, role, name, cx, cy, out matches);
            if (el == null) return "{\\"status\\":\\"notfound\\"}";
            TextPattern tp = null;
            try { tp = el.GetCurrentPattern(TextPattern.Pattern) as TextPattern; } catch { }
            if (tp == null) return "{\\"status\\":\\"unsupported\\"}";
            if (!string.IsNullOrEmpty(text)) {
                System.Windows.Automation.Text.TextPatternRange found = tp.DocumentRange.FindText(text, false, false);
                if (found == null) return "{\\"status\\":\\"notfound\\"}";
                found.Select();
            } else {
                System.Windows.Automation.Text.TextPatternRange range = tp.DocumentRange.Clone();
                int docLen = tp.DocumentRange.GetText(-1).Length;
                range.MoveEndpointByUnit(System.Windows.Automation.Text.TextPatternRangeEndpoint.Start, System.Windows.Automation.Text.TextUnit.Character, start);
                range.MoveEndpointByUnit(System.Windows.Automation.Text.TextPatternRangeEndpoint.End, System.Windows.Automation.Text.TextUnit.Character, start + Math.Max(0, length) - docLen);
                range.Select();
            }
            Thread.Sleep(30);
            string status = "selected";
            try {
                System.Windows.Automation.Text.TextPatternRange[] selRanges = tp.GetSelection();
                if (selRanges != null && selRanges.Length > 0) {
                    string got = selRanges[0].GetText(-1) ?? "";
                    string want = null;
                    if (!string.IsNullOrEmpty(text)) want = text;
                    else if (length == 0) want = "";
                    if (want != null && got != want) status = "mismatch";
                }
            } catch { }
            return "{\\"status\\":\\"" + status + "\\"}";
        } catch {
            return "{\\"status\\":\\"error\\"}";
        }
    }

    public static string FocusSignatureJson(long hwnd, string role, string name, int cx, int cy) {
        try {
            int matches;
            AutomationElement el = FindBySignature(hwnd, role, name, cx, cy, out matches);
            if (el == null) return "{\\"focused\\":false,\\"status\\":\\"notfound\\"}";
            bool focused = false;
            try { el.SetFocus(); focused = true; } catch { focused = false; }
            Thread.Sleep(25);
            return "{\\"focused\\":" + (focused ? "true" : "false") + ",\\"status\\":\\"ok\\"}";
        } catch { return "{\\"focused\\":false,\\"status\\":\\"error\\"}"; }
    }

    public static string ElementValueJson(long hwnd, string role, string name, int cx, int cy) {
        try {
            int matches;
            AutomationElement el = FindBySignature(hwnd, role, name, cx, cy, out matches);
            if (el == null) return "{\\"found\\":false}";
            string val = null; bool ro = true;
            bool hasVal = TryValue(el, out val, out ro);
            if (!hasVal) {
                try {
                    TextPattern tp = el.GetCurrentPattern(TextPattern.Pattern) as TextPattern;
                    if (tp != null) { val = tp.DocumentRange.GetText(4000); hasVal = val != null; }
                } catch { }
            }
            return "{\\"found\\":true,\\"value\\":" + (hasVal ? "\\"" + EscJson(val ?? "") + "\\"" : "null") + "}";
        } catch { return "{\\"found\\":false}"; }
    }

    public static string ElementScrollJson(long hwnd, string role, string name, int cx, int cy, string direction, int amount) {
        try {
            int matches;
            AutomationElement el = FindBySignature(hwnd, role, name, cx, cy, out matches);
            if (el == null) return "{\\"status\\":\\"notfound\\"}";
            AutomationElement cur = el;
            for (int depth = 0; depth < 14 && cur != null; depth++) {
                try {
                    ScrollItemPattern sip = cur.GetCurrentPattern(ScrollItemPattern.Pattern) as ScrollItemPattern;
                    if (sip != null) {
                        sip.ScrollIntoView();
                        return "{\\"status\\":\\"scrolled\\"}";
                    }
                } catch { }
                try {
                    ScrollPattern scp = cur.GetCurrentPattern(ScrollPattern.Pattern) as ScrollPattern;
                    if (scp != null) {
                        int steps = Math.Max(1, Math.Min(20, amount));
                        bool horiz = direction == "left" || direction == "right";
                        bool neg = direction == "up" || direction == "left";
                        ScrollAmount hAmt = horiz ? (neg ? ScrollAmount.SmallDecrement : ScrollAmount.SmallIncrement) : ScrollAmount.NoAmount;
                        ScrollAmount vAmt = horiz ? ScrollAmount.NoAmount : (neg ? ScrollAmount.SmallDecrement : ScrollAmount.SmallIncrement);
                        for (int i = 0; i < steps; i++) scp.Scroll(hAmt, vAmt);
                        return "{\\"status\\":\\"scrolled\\"}";
                    }
                } catch { }
                try { cur = TreeWalker.ControlViewWalker.GetParent(cur); } catch { break; }
            }
            return "{\\"status\\":\\"unsupported\\"}";
        } catch { return "{\\"status\\":\\"error\\"}"; }
    }

    public static string HitTestInvokeJson(int x, int y) {
        try {
            AutomationElement el = AutomationElement.FromPoint(new System.Windows.Point(x, y));
            if (el == null) return "{\\"result\\":\\"miss\\"}";
            try {
                InvokePattern ip = el.GetCurrentPattern(InvokePattern.Pattern) as InvokePattern;
                if (ip != null) { ip.Invoke(); return "{\\"result\\":\\"invoked\\"}"; }
            } catch { return "{\\"result\\":\\"possibly_sent\\"}"; }
            try {
                TogglePattern tp = el.GetCurrentPattern(TogglePattern.Pattern) as TogglePattern;
                if (tp != null) { tp.Toggle(); return "{\\"result\\":\\"invoked\\"}"; }
            } catch { return "{\\"result\\":\\"possibly_sent\\"}"; }
            try {
                SelectionItemPattern sp = el.GetCurrentPattern(SelectionItemPattern.Pattern) as SelectionItemPattern;
                if (sp != null) { sp.Select(); return "{\\"result\\":\\"invoked\\"}"; }
            } catch { return "{\\"result\\":\\"possibly_sent\\"}"; }
            return "{\\"result\\":\\"miss\\"}";
        } catch { return "{\\"result\\":\\"timeout\\"}"; }
    }

    private static IntPtr ChildAtPoint(IntPtr fallback, int x, int y) {
        try {
            IntPtr child = WindowFromPoint(new POINT { X = x, Y = y });
            if (child != IntPtr.Zero) return child;
        } catch { }
        return fallback;
    }

    private static IntPtr FocusedDescendantHwnd(long hwnd) {
        IntPtr h = new IntPtr(hwnd);
        try {
            AutomationElement root = RootFromHwnd(hwnd);
            if (root != null) {
                List<AutomationElement> stack = new List<AutomationElement>();
                stack.Add(root);
                int guard = 0;
                while (stack.Count > 0 && guard < 3000) {
                    guard++;
                    AutomationElement el = stack[stack.Count - 1];
                    stack.RemoveAt(stack.Count - 1);
                    try {
                        if (el.Current.HasKeyboardFocus) {
                            Rect r = el.Current.BoundingRectangle;
                            int cx = (int)Math.Round(r.Left) + (int)Math.Round(r.Width) / 2;
                            int cy = (int)Math.Round(r.Top) + (int)Math.Round(r.Height) / 2;
                            return ChildAtPoint(h, cx, cy);
                        }
                    } catch { }
                    try {
                        AutomationElementCollection kids = el.FindAll(TreeScope.Children, Condition.TrueCondition);
                        for (int i = kids.Count - 1; i >= 0; i--) stack.Add(kids[i]);
                    } catch { }
                }
            }
        } catch { }
        return h;
    }

    private static IntPtr ClientLParam(IntPtr hWnd, int screenX, int screenY) {
        POINT p = new POINT { X = screenX, Y = screenY };
        ScreenToClient(hWnd, ref p);
        return (IntPtr)((p.Y << 16) | (p.X & 0xFFFF));
    }

    public static string PostClickJson(long hwnd, int x, int y, string button, int clicks) {
        IntPtr h = ChildAtPoint(new IntPtr(hwnd), x, y);
        uint downMsg = 0x0201, upMsg = 0x0202, dblMsg = 0x0203;
        UIntPtr mk = (UIntPtr)0x0001;
        if (button == "right") { downMsg = 0x0204; upMsg = 0x0205; dblMsg = 0x0206; mk = (UIntPtr)0x0008; }
        else if (button == "middle") { downMsg = 0x0207; upMsg = 0x0208; dblMsg = 0x0209; mk = (UIntPtr)0x0010; }
        IntPtr lp = ClientLParam(h, x, y);
        int n = Math.Max(1, Math.Min(3, clicks));
        for (int i = 0; i < n; i++) {
            uint first = (i == 0) ? downMsg : dblMsg;
            if (!PostMessage(h, first, mk, lp)) return "{\\"ok\\":false,\\"error\\":\\"failed\\"}";
            Thread.Sleep(4);
            if (!PostMessage(h, upMsg, UIntPtr.Zero, lp)) return "{\\"ok\\":false,\\"error\\":\\"failed\\"}";
            if (i + 1 < n) Thread.Sleep(30);
        }
        return "{\\"ok\\":true}";
    }

    public static string PostKeyJson(long hwnd, int vk, int codePoint) {
        IntPtr h = FocusedDescendantHwnd(hwnd);
        if (!PostMessage(h, 0x0100, (UIntPtr)vk, (IntPtr)1)) return "{\\"ok\\":false,\\"error\\":\\"failed\\"}";
        Thread.Sleep(4);
        if (codePoint > 0 && codePoint <= 0xFFFF) PostMessage(h, 0x0102, (UIntPtr)codePoint, (IntPtr)1);
        if (!PostMessage(h, 0x0101, (UIntPtr)vk, (IntPtr)(1 | (1 << 30) | (1 << 31)))) return "{\\"ok\\":false,\\"error\\":\\"failed\\"}";
        return "{\\"ok\\":true}";
    }

    public static string PostCharJson(long hwnd, string text) {
        IntPtr h = FocusedDescendantHwnd(hwnd);
        foreach (char ch in (text ?? "")) {
            if (!PostMessage(h, 0x0102, (UIntPtr)(ushort)ch, (IntPtr)1)) return "{\\"ok\\":false,\\"error\\":\\"failed\\"}";
        }
        return "{\\"ok\\":true}";
    }

    public static string PostScrollJson(long hwnd, string direction, int pages, int x, int y) {
        IntPtr h = new IntPtr(hwnd);
        int px = x, py = y;
        if (px < 0 || py < 0) {
            RECT cr;
            GetClientRect(h, out cr);
            POINT tl = new POINT { X = cr.Left, Y = cr.Top };
            POINT br = new POINT { X = cr.Right, Y = cr.Bottom };
            ClientToScreen(h, ref tl);
            ClientToScreen(h, ref br);
            px = (tl.X + br.X) / 2; py = (tl.Y + br.Y) / 2;
        }
        if (x >= 0 && y >= 0) h = ChildAtPoint(h, px, py);
        IntPtr lp = ClientLParam(h, px, py);
        int delta = Math.Max(1, pages) * 360;
        bool horiz = direction == "left" || direction == "right";
        int signed = (direction == "up" || direction == "right") ? delta : -delta;
        uint msg = horiz ? 0x020Eu : 0x020Au;
        UIntPtr wp = (UIntPtr)((signed & 0xFFFF) << 16);
        if (!PostMessage(h, msg, wp, lp)) return "{\\"ok\\":false,\\"error\\":\\"failed\\"}";
        return "{\\"ok\\":true}";
    }

    public static string PostDragJson(long hwnd, int x1, int y1, int x2, int y2) {
        IntPtr h = ChildAtPoint(new IntPtr(hwnd), x1, y1);
        IntPtr lp1 = ClientLParam(h, x1, y1);
        if (!PostMessage(h, 0x0201, (UIntPtr)0x0001, lp1)) return "{\\"ok\\":false,\\"error\\":\\"failed\\"}";
        int steps = 12;
        for (int i = 1; i <= steps; i++) {
            int px = x1 + (x2 - x1) * i / steps;
            int py = y1 + (y2 - y1) * i / steps;
            IntPtr lp = ClientLParam(h, px, py);
            if (!PostMessage(h, 0x0200, (UIntPtr)0x0001, lp)) break;
            Thread.Sleep(4);
        }
        IntPtr lp2 = ClientLParam(h, x2, y2);
        PostMessage(h, 0x0202, UIntPtr.Zero, lp2);
        return "{\\"ok\\":true}";
    }
}
'@

Add-Type -TypeDefinition $csharp -Language CSharp -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase

function Resolve-VkCode([string]$k) {
    $u = $k.Trim().ToLowerInvariant()
    switch ($u) {
        "return" { return 0x0D }
        "enter" { return 0x0D }
        "kp_enter" { return 0x0D }
        "escape" { return 0x1B }
        "esc" { return 0x1B }
        "tab" { return 0x09 }
        "backspace" { return 0x08 }
        "back_space" { return 0x08 }
        "delete" { return 0x2E }
        "del" { return 0x2E }
        "insert" { return 0x2D }
        "space" { return 0x20 }
        " " { return 0x20 }
        "up" { return 0x26 }
        "arrowup" { return 0x26 }
        "down" { return 0x28 }
        "arrowdown" { return 0x28 }
        "left" { return 0x25 }
        "arrowleft" { return 0x25 }
        "right" { return 0x27 }
        "arrowright" { return 0x27 }
        "home" { return 0x24 }
        "end" { return 0x23 }
        "pageup" { return 0x21 }
        "page_up" { return 0x21 }
        "prior" { return 0x21 }
        "pagedown" { return 0x22 }
        "page_down" { return 0x22 }
        "next" { return 0x22 }
        "win" { return 0x5B }
        "super" { return 0x5B }
        "super_l" { return 0x5B }
        "meta" { return 0x5B }
        "f1" { return 0x70 }
        "f2" { return 0x71 }
        "f3" { return 0x72 }
        "f4" { return 0x73 }
        "f5" { return 0x74 }
        "f6" { return 0x75 }
        "f7" { return 0x76 }
        "f8" { return 0x77 }
        "f9" { return 0x78 }
        "f10" { return 0x79 }
        "f11" { return 0x7A }
        "f12" { return 0x7B }
        "plus" { return 0xBB }
        "equal" { return 0xBB }
        "=" { return 0xBB }
        "minus" { return 0xBD }
        "-" { return 0xBD }
        default {
            if ($u.Length -eq 1) {
                $ch = [int][char]$u.ToUpperInvariant()
                if (($ch -ge 0x30 -and $ch -le 0x39) -or ($ch -ge 0x41 -and $ch -le 0x5A)) {
                    return [byte]$ch
                }
            }
            return 0
        }
    }
}

$script:ntOcr = $null

function Initialize-NtOcr {
    if ($script:ntOcr) { return $script:ntOcr }
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    Add-Type -AssemblyName System.Drawing
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
    $op1 = 'IAsyncOperation' + [char]96 + '1'
    $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq $op1 })[0]
    $engines = @{}
    foreach ($lang in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) {
        $e = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
        if ($e) { $engines[$lang.LanguageTag] = $e }
    }
    $script:ntOcr = @{ asTask = $asTask; engines = $engines; profile = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
    return $script:ntOcr
}

function Wait-NtOcr($ocr, $op, [Type]$t) {
    $task = $ocr.asTask.MakeGenericMethod($t).Invoke($null, @($op))
    if (-not $task.Wait(15000)) { throw "OCR timeout" }
    return $task.Result
}

function Select-NtOcrEngine($ocr, [string]$q) {
    $arabic = $false
    $latin = $false
    foreach ($ch in $q.ToCharArray()) {
        $c = [int]$ch
        if ($c -ge 0x0600 -and $c -le 0x06FF) { $arabic = $true }
        elseif (($c -ge 0x41 -and $c -le 0x5A) -or ($c -ge 0x61 -and $c -le 0x7A)) { $latin = $true }
    }
    $prefix = if ($arabic) { 'ar' } elseif ($latin) { 'en' } else { '' }
    if ($prefix) {
        foreach ($tag in $ocr.engines.Keys) { if ($tag.StartsWith($prefix)) { return @{ tag = $tag; engine = $ocr.engines[$tag] } } }
    }
    if ($ocr.profile) { return @{ tag = $ocr.profile.RecognizerLanguage.LanguageTag; engine = $ocr.profile } }
    foreach ($tag in $ocr.engines.Keys) { return @{ tag = $tag; engine = $ocr.engines[$tag] } }
    throw "No Windows OCR language is installed"
}

function Get-NtNorm([string]$t) {
    return $t.ToLowerInvariant() -replace '[\\s\\p{P}]', ''
}

function Invoke-NtOcr([int]$x1, [int]$y1, [int]$x2, [int]$y2, [string]$query) {
    $ocr = Initialize-NtOcr
    $pick = Select-NtOcrEngine $ocr $query
    $w = [Math]::Max(8, $x2 - $x1)
    $h = [Math]::Max(8, $y2 - $y1)
    $scale = if ([Math]::Max($w, $h) -le 1400) { 2.0 } else { 1.0 }
    $maxDim = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
    if ([Math]::Max($w, $h) * $scale -gt $maxDim) { $scale = $maxDim / [Math]::Max($w, $h) }
    $src = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($src)
    $g.CopyFromScreen($x1, $y1, 0, 0, $src.Size)
    $g.Dispose()
    $bmp = $src
    if ($scale -ne 1.0) {
        $bmp = New-Object System.Drawing.Bitmap ([int]($w * $scale)), ([int]($h * $scale))
        $g2 = [System.Drawing.Graphics]::FromImage($bmp)
        $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g2.DrawImage($src, 0, 0, $bmp.Width, $bmp.Height)
        $g2.Dispose()
        $src.Dispose()
    }
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Bmp)
    $bmp.Dispose()
    [void]$ms.Seek(0, 0)
    $ras = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms)
    $dec = Wait-NtOcr $ocr ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $sb = Wait-NtOcr $ocr ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $res = Wait-NtOcr $ocr ($pick.engine.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult])
    $sb.Dispose()
    $ms.Dispose()
    $q = Get-NtNorm $query
    $lines = New-Object System.Collections.ArrayList
    $found = New-Object System.Collections.ArrayList
    foreach ($line in $res.Lines) {
        $words = @($line.Words)
        $n = $words.Count
        if ($n -eq 0) { continue }
        $bx = New-Object 'double[]' $n; $by = New-Object 'double[]' $n; $br = New-Object 'double[]' $n; $bb = New-Object 'double[]' $n
        $norms = New-Object 'string[]' $n
        for ($k = 0; $k -lt $n; $k++) {
            $r = $words[$k].BoundingRect
            $bx[$k] = $x1 + $r.X / $scale; $by[$k] = $y1 + $r.Y / $scale
            $br[$k] = $x1 + ($r.X + $r.Width) / $scale; $bb[$k] = $y1 + ($r.Y + $r.Height) / $scale
            if ($q) { $norms[$k] = Get-NtNorm $words[$k].Text }
        }
        [void]$lines.Add(@{ text = $line.Text; x1 = [int][Linq.Enumerable]::Min($bx); y1 = [int][Linq.Enumerable]::Min($by); x2 = [int][Linq.Enumerable]::Max($br); y2 = [int][Linq.Enumerable]::Max($bb) })
        if (-not $q) { continue }
        for ($i = 0; $i -lt $n; $i++) {
            for ($j = $i; $j -lt $n; $j++) {
                $fwd = [string]::Join('', $norms, $i, $j - $i + 1)
                if ($fwd.Length -gt $q.Length * 3 + 8) { break }
                $part = $norms[$i..$j]
                [array]::Reverse($part)
                $rev = [string]::Join('', $part)
                if (-not ($fwd.Contains($q) -or $rev.Contains($q))) { continue }
                $s0 = $i
                while ($s0 -lt $j) {
                    $sf = [string]::Join('', $norms, $s0 + 1, $j - $s0)
                    $sp = $norms[($s0 + 1)..$j]
                    [array]::Reverse($sp)
                    if ($sf.Contains($q) -or ([string]::Join('', $sp)).Contains($q)) { $s0++ } else { break }
                }
                $tf = [string]::Join('', $norms, $s0, $j - $s0 + 1)
                $tp = $norms[$s0..$j]
                [array]::Reverse($tp)
                $mx = 1e9; $my = 1e9; $mr = -1e9; $mb = -1e9; $texts = @()
                for ($k = $s0; $k -le $j; $k++) {
                    $mx = [Math]::Min($mx, $bx[$k]); $my = [Math]::Min($my, $by[$k]); $mr = [Math]::Max($mr, $br[$k]); $mb = [Math]::Max($mb, $bb[$k])
                    $texts += $words[$k].Text
                }
                [void]$found.Add(@{ text = ($texts -join ' '); x1 = [int]$mx; y1 = [int]$my; x2 = [int]$mr; y2 = [int]$mb; exact = ($tf -eq $q -or ([string]::Join('', $tp)) -eq $q) })
                $i = $j
                break
            }
        }
    }
    return @{ lang = $pick.tag; lines = $lines; matches = $found }
}

Write-Output '{"ready":true}'

:ntloop while ($null -ne ($line = [Console]::In.ReadLine())) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $id = 0
    try {
        $req = $line | ConvertFrom-Json
        $id = $req.id
        $cmd = [string]$req.cmd

        switch ($cmd) {
            "exit" {
                break ntloop
            }
            "cursor" {
                $pt = New-Object NtDesktopWin32+POINT
                [void][NtDesktopWin32]::GetCursorPos([ref]$pt)
                $res = @{
                    id = $id
                    ok = $true
                    x = $pt.X
                    y = $pt.Y
                    screenW = [NtDesktopWin32]::ScreenWidth()
                    screenH = [NtDesktopWin32]::ScreenHeight()
                    originX = [NtDesktopWin32]::VirtualScreenX()
                    originY = [NtDesktopWin32]::VirtualScreenY()
                    activeTitle = [NtDesktopWin32]::ActiveWindowTitle()
                    activeProc = [NtDesktopWin32]::ActiveWindowProcess()
                }
                Write-Output ($res | ConvertTo-Json -Compress)
            }
            "move" {
                $dur = if ($null -ne $req.durationMs) { [int]$req.durationMs } else { -1 }
                [NtDesktopWin32]::SmoothMove([int]$req.x, [int]$req.y, $dur, [bool]$req.straight)
                $pt = New-Object NtDesktopWin32+POINT
                [void][NtDesktopWin32]::GetCursorPos([ref]$pt)
                $hit = [NtDesktopWin32]::FastHitTestJson($pt.X, $pt.Y)
                $at = [NtDesktopWin32]::EscJson([NtDesktopWin32]::ActiveWindowTitle())
                $pl = ([NtDesktopWin32]::LastPlaced).ToString().ToLowerInvariant()
                $inf = ([NtDesktopWin32]::LastInterfered).ToString().ToLowerInvariant()
                $ab = ([NtDesktopWin32]::LastAborted).ToString().ToLowerInvariant()
                Write-Output ("{""id"":$id,""ok"":true,""x"":$($pt.X),""y"":$($pt.Y),""placed"":$pl,""interfered"":$inf,""aborted"":$ab,""activeTitle"":""$at"",""hit"":$hit}")
            }
            "click" {
                $btn = if ($req.button) { [string]$req.button } else { "left" }
                $cnt = if ($null -ne $req.count) { [int]$req.count } elseif ([bool]$req.double) { 2 } else { 1 }
                $mv = if ($null -ne $req.moveMs) { [int]$req.moveMs } else { -1 }
                [NtDesktopWin32]::Click($btn, [int]$req.x, [int]$req.y, $cnt, $mv)
                $pt = New-Object NtDesktopWin32+POINT
                [void][NtDesktopWin32]::GetCursorPos([ref]$pt)
                $hx = if ([int]$req.x -ge 0) { [int]$req.x } else { $pt.X }
                $hy = if ([int]$req.y -ge 0) { [int]$req.y } else { $pt.Y }
                $hit = [NtDesktopWin32]::FastHitTestJson($hx, $hy)
                $at = [NtDesktopWin32]::EscJson([NtDesktopWin32]::ActiveWindowTitle())
                $pl = ([NtDesktopWin32]::LastPlaced).ToString().ToLowerInvariant()
                $inf = ([NtDesktopWin32]::LastInterfered).ToString().ToLowerInvariant()
                Write-Output ("{""id"":$id,""ok"":true,""x"":$($pt.X),""y"":$($pt.Y),""tx"":$hx,""ty"":$hy,""placed"":$pl,""interfered"":$inf,""activeTitle"":""$at"",""hit"":$hit}")
            }
            "mouseButton" {
                $btn = if ($req.button) { [string]$req.button } else { "left" }
                $mv = if ($null -ne $req.moveMs) { [int]$req.moveMs } else { -1 }
                $rx2 = if ($null -ne $req.restoreX) { [int]$req.restoreX } else { -1 }
                $ry2 = if ($null -ne $req.restoreY) { [int]$req.restoreY } else { -1 }
                [NtDesktopWin32]::MouseButton($btn, [bool]$req.down, [int]$req.x, [int]$req.y, $mv, $rx2, $ry2)
                Write-Output (@{ id = $id; ok = $true; placed = [NtDesktopWin32]::LastPlaced; interfered = [NtDesktopWin32]::LastInterfered; restored = [NtDesktopWin32]::LastRestored; activeTitle = [NtDesktopWin32]::ActiveWindowTitle() } | ConvertTo-Json -Compress)
            }
            "dragPath" {
                $rx3 = if ($null -ne $req.restoreX) { [int]$req.restoreX } else { -1 }
                $ry3 = if ($null -ne $req.restoreY) { [int]$req.restoreY } else { -1 }
                $dur3 = if ($null -ne $req.durMs) { [int]$req.durMs } else { 400 }
                [NtDesktopWin32]::DragPath([int]$req.x1, [int]$req.y1, [int]$req.x2, [int]$req.y2, $dur3, $rx3, $ry3)
                $pt = New-Object NtDesktopWin32+POINT
                [void][NtDesktopWin32]::GetCursorPos([ref]$pt)
                $hit = [NtDesktopWin32]::FastHitTestJson([int]$req.x2, [int]$req.y2)
                $at = [NtDesktopWin32]::EscJson([NtDesktopWin32]::ActiveWindowTitle())
                $pl = ([NtDesktopWin32]::LastPlaced).ToString().ToLowerInvariant()
                $inf = ([NtDesktopWin32]::LastInterfered).ToString().ToLowerInvariant()
                $ab = ([NtDesktopWin32]::LastAborted).ToString().ToLowerInvariant()
                Write-Output ("{""id"":$id,""ok"":true,""x"":$($pt.X),""y"":$($pt.Y),""placed"":$pl,""interfered"":$inf,""aborted"":$ab,""activeTitle"":""$at"",""hit"":$hit}")
            }
            "dragPathPoints" {
                $rx4 = if ($null -ne $req.restoreX) { [int]$req.restoreX } else { -1 }
                $ry4 = if ($null -ne $req.restoreY) { [int]$req.restoreY } else { -1 }
                $dur4 = if ($null -ne $req.durMs) { [int]$req.durMs } else { 400 }
                [NtDesktopWin32]::DragPathPoints([int[]]$req.xs, [int[]]$req.ys, $dur4, $rx4, $ry4)
                $pt = New-Object NtDesktopWin32+POINT
                [void][NtDesktopWin32]::GetCursorPos([ref]$pt)
                $lastX = [int]$req.xs[$req.xs.Length - 1]
                $lastY = [int]$req.ys[$req.ys.Length - 1]
                $hit = [NtDesktopWin32]::FastHitTestJson($lastX, $lastY)
                $at = [NtDesktopWin32]::EscJson([NtDesktopWin32]::ActiveWindowTitle())
                $pl = ([NtDesktopWin32]::LastPlaced).ToString().ToLowerInvariant()
                $inf = ([NtDesktopWin32]::LastInterfered).ToString().ToLowerInvariant()
                $ab = ([NtDesktopWin32]::LastAborted).ToString().ToLowerInvariant()
                Write-Output ("{""id"":$id,""ok"":true,""x"":$($pt.X),""y"":$($pt.Y),""placed"":$pl,""interfered"":$inf,""aborted"":$ab,""activeTitle"":""$at"",""hit"":$hit}")
            }
            "restoreCursor" {
                [NtDesktopWin32]::WarpCursor([int]$req.x, [int]$req.y)
                Write-Output (@{ id = $id; ok = $true } | ConvertTo-Json -Compress)
            }
            "scroll" {
                $dir = if ($req.direction) { [string]$req.direction } else { "down" }
                $amt = if ($null -ne $req.amount) { [int]$req.amount } else { 3 }
                $sx = if ($null -ne $req.x) { [int]$req.x } else { -1 }
                $sy = if ($null -ne $req.y) { [int]$req.y } else { -1 }
                $mv2 = if ($null -ne $req.moveMs) { [int]$req.moveMs } else { -1 }
                [NtDesktopWin32]::Scroll($dir, $amt, $sx, $sy, $mv2)
                Write-Output (@{ id = $id; ok = $true; placed = [NtDesktopWin32]::LastPlaced; interfered = [NtDesktopWin32]::LastInterfered; activeTitle = [NtDesktopWin32]::ActiveWindowTitle() } | ConvertTo-Json -Compress)
            }
            "type" {
                if ([bool]$req.clear) {
                    [NtDesktopWin32]::PressVk([byte[]]@(0x11), [byte]0x41, 20)
                    [System.Threading.Thread]::Sleep(15)
                    [NtDesktopWin32]::PressVk([byte[]]@(), [byte]0x08, 20)
                    [System.Threading.Thread]::Sleep(15)
                }
                $dl = if ($null -ne $req.delayMs) { [int]$req.delayMs } else { 0 }
                [NtDesktopWin32]::TypeUnicode([string]$req.text, $dl)
                Write-Output (@{ id = $id; ok = $true; activeTitle = [NtDesktopWin32]::ActiveWindowTitle() } | ConvertTo-Json -Compress)
            }
            "key" {
                $combo = ([string]$req.key).Trim()
                $parts = $combo -split '\\+'
                $mods = New-Object System.Collections.Generic.List[byte]
                $mainKey = [byte]0
                foreach ($p in $parts) {
                    $pl = $p.Trim().ToLowerInvariant()
                    if ($pl -eq "ctrl" -or $pl -eq "control") { $mods.Add(0x11) }
                    elseif ($pl -eq "alt" -or $pl -eq "menu") { $mods.Add(0x12) }
                    elseif ($pl -eq "shift") { $mods.Add(0x10) }
                    elseif ($pl -eq "win" -or $pl -eq "super" -or $pl -eq "meta" -or $pl -eq "cmd") { $mods.Add(0x5B) }
                    else { $mainKey = Resolve-VkCode $pl }
                }
                $hm = if ($null -ne $req.holdMs) { [int]$req.holdMs } else { 30 }
                if ($mainKey -eq 0 -and $mods.Count -eq 0 -and $combo.Length -eq 1) {
                    [NtDesktopWin32]::TypeUnicode($combo, 10)
                } else {
                    [NtDesktopWin32]::PressVk($mods.ToArray(), $mainKey, $hm)
                }
                Write-Output (@{ id = $id; ok = $true; activeTitle = [NtDesktopWin32]::ActiveWindowTitle() } | ConvertTo-Json -Compress)
            }
            "windows" {
                $jsonArr = [NtDesktopWin32]::ListWindowsJson()
                Write-Output ("{""id"":$id,""ok"":true,""windows"":$jsonArr}")
            }
            "focusWindow" {
                $r = [NtDesktopWin32]::FocusWindowByQuery([string]$req.query, [bool]$req.maximize)
                $at = [NtDesktopWin32]::ActiveWindowTitle()
                $ap = [NtDesktopWin32]::ActiveWindowProcess()
                Write-Output (@{ id = $id; ok = $true; found = ($r -ne 0); focused = ($r -eq 1); activeTitle = $at; activeProc = $ap } | ConvertTo-Json -Compress)
            }
            "foreground" {
                Write-Output (@{ id = $id; ok = $true; activeTitle = [NtDesktopWin32]::ActiveWindowTitle(); activeProc = [NtDesktopWin32]::ActiveWindowProcess() } | ConvertTo-Json -Compress)
            }
            "hitTest" {
                $hit = [NtDesktopWin32]::FastHitTestJson([int]$req.x, [int]$req.y)
                Write-Output ("{""id"":$id,""ok"":true,""hit"":$hit}")
            }
            "inspectUi" {
                $max = if ($null -ne $req.maxItems) { [int]$req.maxItems } else { 40 }
                $useR = $null -ne $req.regionX1
                $r1x = if ($useR) { [int]$req.regionX1 } else { 0 }
                $r1y = if ($useR) { [int]$req.regionY1 } else { 0 }
                $r2x = if ($useR) { [int]$req.regionX2 } else { 0 }
                $r2y = if ($useR) { [int]$req.regionY2 } else { 0 }
                $arr = [NtDesktopWin32]::InspectUiBounded($max, 6000, $useR, $r1x, $r1y, $r2x, $r2y)
                $at = [NtDesktopWin32]::EscJson([NtDesktopWin32]::ActiveWindowTitle())
                $ap = [NtDesktopWin32]::EscJson([NtDesktopWin32]::ActiveWindowProcess())
                Write-Output ("{""id"":$id,""ok"":true,""activeTitle"":""$at"",""activeProc"":""$ap"",""elements"":$arr}")
            }
            "findTarget" {
                $found = [NtDesktopWin32]::FindTargetBounded([string]$req.query, 3000)
                Write-Output ("{""id"":$id,""ok"":true,""element"":$found}")
            }
            "focusTarget" {
                $found = [NtDesktopWin32]::FocusTargetBounded([string]$req.query, 3000)
                Write-Output ("{""id"":$id,""ok"":true,""element"":$found}")
            }
            "elementState" {
                $ex = if ($null -ne $req.expectedX) { [int]$req.expectedX } else { -1 }
                $ey = if ($null -ne $req.expectedY) { [int]$req.expectedY } else { -1 }
                $to = if ($null -ne $req.timeoutMs) { $req.timeoutMs -as [int] }
                if ($null -eq $to) { $to = 3000 } elseif ($to -lt 250) { $to = 250 } elseif ($to -gt 3000) { $to = 3000 }
                $st = [NtDesktopWin32]::ElementStateBounded([string]$req.query, $ex, $ey, $to)
                Write-Output ("{""id"":$id,""ok"":true,""state"":$st}")
            }
            "invokeTarget" {
                $ex = if ($null -ne $req.expectedX) { [int]$req.expectedX } else { -1 }
                $ey = if ($null -ne $req.expectedY) { [int]$req.expectedY } else { -1 }
                $rr = [NtDesktopWin32]::InvokeTargetBounded([string]$req.query, $ex, $ey, 6000)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$rr}")
            }
            "setValueTarget" {
                $ex = if ($null -ne $req.expectedX) { [int]$req.expectedX } else { -1 }
                $ey = if ($null -ne $req.expectedY) { [int]$req.expectedY } else { -1 }
                $rr = [NtDesktopWin32]::SetValueTargetBounded([string]$req.query, [string]$req.text, $ex, $ey, 6000)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$rr}")
            }
            "windowContext" {
                $ctx = [NtDesktopWin32]::WindowContextJson([long]$req.hwnd)
                Write-Output ("{""id"":$id,""ok"":true,""context"":$ctx}")
            }
            "activateWindowHwnd" {
                $act = [NtDesktopWin32]::ActivateWindowHwndJson([long]$req.hwnd)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$act}")
            }
            "restoreForeground" {
                $rr2 = [NtDesktopWin32]::RestoreForegroundJson([long]$req.hwnd)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$rr2}")
            }
            "setWindowFrame" {
                $sf = [NtDesktopWin32]::SetWindowFrameJson([long]$req.hwnd, [int]$req.x, [int]$req.y, [int]$req.width, [int]$req.height)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$sf}")
            }
            "focusWindowHwnd" {
                $fw2 = [NtDesktopWin32]::FocusWindowByHwndJson([long]$req.hwnd, [bool]$req.maximize)
                Write-Output ("{""id"":$id,""ok"":true,""context"":$fw2}")
            }
            "classifyWindow" {
                $cl = [NtDesktopWin32]::ClassifyWindowJson([long]$req.hwnd, [string]$req.kind)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$cl}")
            }
            "captureTree" {
                $mx = if ($null -ne $req.maxItems) { [int]$req.maxItems } else { 600 }
                $arr2 = [NtDesktopWin32]::CaptureTreeBounded([long]$req.hwnd, $mx, 12000)
                $at2 = [NtDesktopWin32]::EscJson([NtDesktopWin32]::ActiveWindowTitle())
                Write-Output ("{""id"":$id,""ok"":true,""activeTitle"":""$at2"",""elements"":$arr2}")
            }
            "patternCall" {
                $pr = [NtDesktopWin32]::PatternCallBounded([long]$req.hwnd, [string]$req.role, [string]$req.name, [int]$req.cx, [int]$req.cy, [string]$req.rung, 8000)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$pr}")
            }
            "selectTextElement" {
                $st2 = [NtDesktopWin32]::SelectTextElementJson([long]$req.hwnd, [string]$req.role, [string]$req.name, [int]$req.cx, [int]$req.cy, [int]$req.start, [int]$req.length, [string]$req.text)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$st2}")
            }
            "focusBySignature" {
                $fb = [NtDesktopWin32]::FocusSignatureJson([long]$req.hwnd, [string]$req.role, [string]$req.name, [int]$req.cx, [int]$req.cy)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$fb}")
            }
            "elementValue" {
                $ev = [NtDesktopWin32]::ElementValueJson([long]$req.hwnd, [string]$req.role, [string]$req.name, [int]$req.cx, [int]$req.cy)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$ev}")
            }
            "elementScroll" {
                $es = [NtDesktopWin32]::ElementScrollJson([long]$req.hwnd, [string]$req.role, [string]$req.name, [int]$req.cx, [int]$req.cy, [string]$req.direction, [int]$req.amount)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$es}")
            }
            "hitTestInvoke" {
                $hi = [NtDesktopWin32]::HitTestInvokeJson([int]$req.x, [int]$req.y)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$hi}")
            }
            "postClick" {
                $pc = [NtDesktopWin32]::PostClickJson([long]$req.hwnd, [int]$req.x, [int]$req.y, [string]$req.button, [int]$req.count)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$pc}")
            }
            "postKey" {
                $vk3 = Resolve-VkCode ([string]$req.key)
                $cp = 0
                $kstr = ([string]$req.key).Trim()
                if ($kstr.Length -eq 1) { $cp = [int][char]$kstr }
                $pk = [NtDesktopWin32]::PostKeyJson([long]$req.hwnd, [int]$vk3, $cp)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$pk}")
            }
            "postChar" {
                $pch = [NtDesktopWin32]::PostCharJson([long]$req.hwnd, [string]$req.text)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$pch}")
            }
            "postScroll" {
                $ps3 = [NtDesktopWin32]::PostScrollJson([long]$req.hwnd, [string]$req.direction, [int]$req.pages, [int]$req.x, [int]$req.y)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$ps3}")
            }
            "postDrag" {
                $pd = [NtDesktopWin32]::PostDragJson([long]$req.hwnd, [int]$req.x1, [int]$req.y1, [int]$req.x2, [int]$req.y2)
                Write-Output ("{""id"":$id,""ok"":true,""result"":$pd}")
            }
            "ocrFind" {
                $ocrRes = Invoke-NtOcr ([int]$req.x1) ([int]$req.y1) ([int]$req.x2) ([int]$req.y2) ([string]$req.query)
                Write-Output (@{ id = $id; ok = $true; lang = $ocrRes.lang; lines = @($ocrRes.lines); matches = @($ocrRes.matches) } | ConvertTo-Json -Compress -Depth 5)
            }
            "ensureNoDialog" {
                $r = [NtDesktopWin32]::EnsureNoDialogJson()
                Write-Output ("{""id"":$id,""ok"":true,""result"":$r}")
            }
            default {
                Write-Output (@{ id = $id; ok = $false; error = "Unknown cmd: $cmd" } | ConvertTo-Json -Compress)
            }
        }
    } catch {
        Write-Output (@{ id = $id; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress)
    }
}
`
