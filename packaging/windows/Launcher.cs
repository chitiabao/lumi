using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32.SafeHandles;

internal sealed class Launcher : Form
{
    const string NameId = "LumiFullDesktop";
    const string Host = "127.0.0.1";
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string Home = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA") ??
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Lumi\Full");
    static readonly string LogPath = Path.Combine(Home, "launcher.log");
    static readonly object LogLock = new object();
    readonly NotifyIcon tray = new NotifyIcon();
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 400 };
    readonly Stopwatch startup = new Stopwatch();
    SafeFileHandle job;
    Process studio, backend;
    string url, health;
    bool ready;

    [STAThread]
    static void Main()
    {
        try
        {
            bool first;
            using (var mutex = new Mutex(true, @"Local\" + NameId, out first))
            {
                if (!first)
                {
                    IntPtr window = FindWindow(null, NameId);
                    if (window != IntPtr.Zero) PostMessage(window, Reopen, IntPtr.Zero, IntPtr.Zero);
                    return;
                }
                Directory.CreateDirectory(Path.Combine(Home, "data"));
                Exception failure = null;
                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
                Application.ThreadException += delegate(object sender, ThreadExceptionEventArgs args) {
                    failure = args.Exception;
                    Application.ExitThread();
                };
                Application.EnableVisualStyles();
                using (var launcher = new Launcher())
                {
                    launcher.StartServices();
                    Application.Run();
                }
                if (failure != null) throw failure;
            }
        }
        catch (Exception error)
        {
            Log(error.ToString());
            Environment.ExitCode = 1;
            MessageBox.Show("Lumi 无法继续运行。\n" + error.Message + "\n日志位置：" + LogPath,
                "Lumi 启动器", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    static void Log(string line)
    {
        if (String.IsNullOrEmpty(line)) return;
        lock (LogLock)
        {
            try { File.AppendAllText(LogPath, DateTime.Now.ToString("s") + " " + line + Environment.NewLine, Encoding.UTF8); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    static int FreePort(int preferred)
    {
        var listener = new TcpListener(IPAddress.Loopback, preferred);
        try
        {
            listener.ExclusiveAddressUse = true;
            listener.Start();
            return ((IPEndPoint)listener.LocalEndpoint).Port;
        }
        catch (SocketException)
        {
            if (preferred == 0) throw;
            return FreePort(0);
        }
        finally { listener.Stop(); }
    }

    void StartServices()
    {
        Text = NameId;
        ShowInTaskbar = false;
        FormClosed += delegate { Application.ExitThread(); };
        Log("启动 Lumi，窗口句柄 " + Handle.ToInt64());
        var menu = new ContextMenuStrip();
        menu.Items.Add("重新打开工作台", null, delegate { OpenStudio(); });
        menu.Items.Add("退出 Lumi", null, delegate { Close(); });
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += delegate { OpenStudio(); };
        tray.Text = "Lumi 正在启动";
        tray.Icon = SystemIcons.Application;
        tray.Visible = true;

        job = CreateJobObject(IntPtr.Zero, null);
        var limits = new ExtendedLimits { LimitFlags = 0x2000 }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (job.IsInvalid || !SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits)))
            throw new Win32Exception(Marshal.GetLastWin32Error());

        int front = FreePort(3000);
        int api;
        do { api = FreePort(8000); } while (api == front);
        url = "http://" + Host + ":" + front + "/?apiPort=" + api;
        health = "http://" + Host + ":" + api + "/api/health";
        Log("启动地址 " + url);

        var py = Service(@"python\python.exe", Root, "-s -B -X utf8 -m uvicorn backend.main:app --workers 1 --host " + Host + " --port " + api + " --no-access-log");
        py.EnvironmentVariables["LUMI_STUDIO_PORT"] = front.ToString();
        py.EnvironmentVariables["LUMI_DATA_DIR"] = Path.Combine(Home, "data");
        py.EnvironmentVariables["PYTHONNOUSERSITE"] = "1";
        py.EnvironmentVariables["PYTHONUTF8"] = "1";
        backend = StartChild(py);

        var node = Service("node.exe", Path.Combine(Root, "studio"), "server.js");
        node.EnvironmentVariables["PORT"] = front.ToString();
        node.EnvironmentVariables["HOSTNAME"] = Host;
        node.EnvironmentVariables["NODE_ENV"] = "production";
        node.EnvironmentVariables["NEXT_TELEMETRY_DISABLED"] = "1";
        studio = StartChild(node);
        startup.Start();
        timer.Tick += CheckServices;
        timer.Start();
    }

    static ProcessStartInfo Service(string exe, string directory, string args)
    {
        var info = new ProcessStartInfo(Path.Combine(Root, exe), args) {
            WorkingDirectory = directory, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8,
            RedirectStandardError = true, StandardErrorEncoding = Encoding.UTF8
        };
        var env = info.EnvironmentVariables;
        env.Clear();
        foreach (string key in new[] { "SystemRoot", "WINDIR", "COMSPEC", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "ProgramData", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS" })
        {
            string value = Environment.GetEnvironmentVariable(key);
            if (value != null) env[key] = value;
        }
        env["PATH"] = Path.Combine(Root, "python") + ";" + Root + ";" + Environment.SystemDirectory + ";" + env["SystemRoot"];
        return info;
    }

    Process StartChild(ProcessStartInfo info)
    {
        Process child = Process.Start(info);
        if (!AssignProcessToJobObject(job, child.Handle))
        {
            int error = Marshal.GetLastWin32Error();
            using (child) { if (!child.HasExited) child.Kill(); }
            throw new Win32Exception(error);
        }
        child.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { Log(e.Data); };
        child.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) { Log(e.Data); };
        child.BeginErrorReadLine();
        child.BeginOutputReadLine();
        return child;
    }

    static bool Healthy(string address)
    {
        var request = (HttpWebRequest)WebRequest.Create(address);
        request.Proxy = null;
        request.AllowAutoRedirect = false;
        request.Timeout = 1500;
        try
        {
            using (var response = (HttpWebResponse)request.GetResponse())
                return response.StatusCode == HttpStatusCode.OK;
        }
        catch (WebException error)
        {
            if (error.Response != null) error.Response.Close();
            return false;
        }
    }

    void CheckServices(object sender, EventArgs args)
    {
        if (backend.HasExited || studio.HasExited)
            throw new InvalidOperationException(backend.HasExited ? "计算服务异常退出。" : "工作台服务异常退出。");
        if (ready) return;
        if (startup.Elapsed.TotalSeconds > 120) throw new TimeoutException("等待本机服务启动超时。");
        if (!Healthy(health) || !Healthy(url)) return;
        ready = true;
        tray.Text = "Lumi 工作台";
        Log("服务就绪 " + url);
        OpenStudio();
    }

    void OpenStudio()
    {
        if (ready) Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
    }

    const int Reopen = 0x8001;
    protected override void WndProc(ref Message message)
    {
        if (message.Msg == Reopen) OpenStudio();
        else base.WndProc(ref message);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !IsDisposed)
        {
            timer.Dispose();
            if (job != null) job.Dispose();
            if (studio != null) studio.Dispose();
            if (backend != null) backend.Dispose();
            tray.Visible = false;
            if (tray.ContextMenuStrip != null) tray.ContextMenuStrip.Dispose();
            tray.Dispose();
            Log("Lumi 已退出");
        }
        base.Dispose(disposing);
    }

    // x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION, including the trailing I/O and memory counters.
    [StructLayout(LayoutKind.Explicit, Size = 144)]
    struct ExtendedLimits { [FieldOffset(16)] public uint LimitFlags; }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern SafeFileHandle CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(SafeFileHandle job, int type, ref ExtendedLimits info, int size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindow(string className, string title);
    [DllImport("user32.dll")]
    static extern bool PostMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);
}
