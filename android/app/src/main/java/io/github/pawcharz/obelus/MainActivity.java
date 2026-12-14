package io.github.pawcharz.obelus;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // The app's own plugin for the library's files (LibraryFilesPlugin), before the bridge starts.
        registerPlugin(LibraryFilesPlugin.class);
        registerPlugin(GoogleSignInPlugin.class);
        registerPlugin(IncomingPlugin.class);
        registerPlugin(HandwritingPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
