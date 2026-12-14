package io.github.pawcharz.obelus;

import android.os.CancellationSignal;
import androidx.core.content.ContextCompat;
import androidx.credentials.ClearCredentialStateRequest;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.ClearCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

/**
 * Sign in with Google, through Android's Credential Manager. Returns Google's ID token, whose
 * "sub" is the same account id the desktop gets, so the phone writes into the same people/
 * folder as every computer signed in to that account. Nothing else is asked for: no Drive, no
 * other Google data.
 *
 * Needs, in the Google Cloud project of the desktop's sign-in: an Android OAuth client for this
 * package and signing key, and a Web client whose id is built in (google_web_client_id).
 */
@CapacitorPlugin(name = "GoogleSignIn")
public class GoogleSignInPlugin extends Plugin {

    private String webClientId() {
        return getContext().getString(R.string.google_web_client_id).trim();
    }

    @PluginMethod
    public void configured(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("configured", !webClientId().isEmpty());
        call.resolve(ret);
    }

    @PluginMethod
    public void signIn(PluginCall call) {
        String clientId = webClientId();
        if (clientId.isEmpty()) {
            call.reject("Google sign-in is not set up in this build of the app.", "NOT_CONFIGURED");
            return;
        }
        GetSignInWithGoogleOption option = new GetSignInWithGoogleOption.Builder(clientId).build();
        GetCredentialRequest request = new GetCredentialRequest.Builder().addCredentialOption(option).build();
        CredentialManager manager = CredentialManager.create(getContext());
        manager.getCredentialAsync(
            getActivity(),
            request,
            new CancellationSignal(),
            ContextCompat.getMainExecutor(getContext()),
            new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                @Override
                public void onResult(GetCredentialResponse response) {
                    Credential c = response.getCredential();
                    if (!(c instanceof CustomCredential) || !GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(c.getType())) {
                        call.reject("Google answered with something other than a sign-in.", "FAILED");
                        return;
                    }
                    try {
                        GoogleIdTokenCredential g = GoogleIdTokenCredential.createFrom(((CustomCredential) c).getData());
                        JSObject ret = new JSObject();
                        ret.put("idToken", g.getIdToken());
                        ret.put("email", g.getId());
                        ret.put("name", g.getDisplayName() == null ? "" : g.getDisplayName());
                        call.resolve(ret);
                    } catch (Exception e) {
                        call.reject("Could not read Google's answer: " + e.getMessage(), "FAILED");
                    }
                }

                @Override
                public void onError(GetCredentialException e) {
                    if (e instanceof GetCredentialCancellationException) call.reject("Sign-in was cancelled", "CANCELLED");
                    else if (e instanceof NoCredentialException) call.reject("No Google account could be used for sign-in on this phone.", "NO_ACCOUNT");
                    else call.reject(String.valueOf(e.getMessage()), "FAILED");
                }
            }
        );
    }

    @PluginMethod
    public void signOut(PluginCall call) {
        CredentialManager manager = CredentialManager.create(getContext());
        manager.clearCredentialStateAsync(
            new ClearCredentialStateRequest(),
            new CancellationSignal(),
            ContextCompat.getMainExecutor(getContext()),
            new CredentialManagerCallback<Void, ClearCredentialException>() {
                @Override
                public void onResult(Void unused) {
                    call.resolve();
                }

                @Override
                public void onError(ClearCredentialException e) {
                    // Signing out of the app does not depend on this; the account is forgotten either way.
                    call.resolve();
                }
            }
        );
    }
}
