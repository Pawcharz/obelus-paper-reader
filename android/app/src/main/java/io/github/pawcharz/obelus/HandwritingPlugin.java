package io.github.pawcharz.obelus;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.common.MlKitException;
import com.google.mlkit.common.model.DownloadConditions;
import com.google.mlkit.common.model.RemoteModelManager;
import com.google.mlkit.vision.digitalink.DigitalInkRecognition;
import com.google.mlkit.vision.digitalink.DigitalInkRecognitionModel;
import com.google.mlkit.vision.digitalink.DigitalInkRecognitionModelIdentifier;
import com.google.mlkit.vision.digitalink.DigitalInkRecognizer;
import com.google.mlkit.vision.digitalink.DigitalInkRecognizerOptions;
import com.google.mlkit.vision.digitalink.Ink;
import com.google.mlkit.vision.digitalink.RecognitionCandidate;
import com.google.mlkit.vision.digitalink.RecognitionContext;
import com.google.mlkit.vision.digitalink.WritingArea;

import org.json.JSONArray;
import org.json.JSONException;

import java.util.HashMap;
import java.util.Map;

/**
 * Reads handwriting on the phone (src/mobile/reader/handwriting.ts), with Google's ML Kit digital
 * ink recognizer. Its model for a language (about 20 MB) is downloaded once, when the user agrees;
 * after that, reading works offline.
 */
@CapacitorPlugin(name = "Handwriting")
public class HandwritingPlugin extends Plugin {

    private final RemoteModelManager models = RemoteModelManager.getInstance();
    private final Map<String, DigitalInkRecognizer> recognizers = new HashMap<>();

    private DigitalInkRecognitionModel model(PluginCall call) {
        String tag = call.getString("language", "en-US");
        DigitalInkRecognitionModelIdentifier id;
        try {
            id = DigitalInkRecognitionModelIdentifier.fromLanguageTag(tag);
        } catch (MlKitException e) {
            id = null;
        }
        if (id == null) {
            call.reject("No handwriting reader for " + tag);
            return null;
        }
        return DigitalInkRecognitionModel.builder(id).build();
    }

    /** Whether the model for a language is on the phone. */
    @PluginMethod
    public void status(PluginCall call) {
        DigitalInkRecognitionModel m = model(call);
        if (m == null) return;
        models.isModelDownloaded(m)
            .addOnSuccessListener(ok -> {
                JSObject out = new JSObject();
                out.put("downloaded", ok);
                call.resolve(out);
            })
            .addOnFailureListener(e -> call.reject(String.valueOf(e.getMessage())));
    }

    /** Downloads the model for a language, on any network. */
    @PluginMethod
    public void download(PluginCall call) {
        DigitalInkRecognitionModel m = model(call);
        if (m == null) return;
        models.download(m, new DownloadConditions.Builder().build())
            .addOnSuccessListener(v -> call.resolve())
            .addOnFailureListener(e -> call.reject(String.valueOf(e.getMessage())));
    }

    /**
     * Reads strokes: [[[x, y, t], ...], ...] in page units and milliseconds since 1970, with the
     * writing area's size in the same units and the text written just before, if any.
     * Resolves to { candidates: [{ text, score }] }, best first.
     */
    @PluginMethod
    public void recognize(PluginCall call) {
        DigitalInkRecognitionModel m = model(call);
        if (m == null) return;
        JSArray strokes = call.getArray("strokes");
        if (strokes == null) {
            call.reject("No strokes");
            return;
        }
        Ink.Builder ink = Ink.builder();
        try {
            for (int i = 0; i < strokes.length(); i++) {
                JSONArray points = strokes.getJSONArray(i);
                Ink.Stroke.Builder stroke = Ink.Stroke.builder();
                for (int j = 0; j < points.length(); j++) {
                    JSONArray p = points.getJSONArray(j);
                    stroke.addPoint(Ink.Point.create((float) p.getDouble(0), (float) p.getDouble(1), p.getLong(2)));
                }
                ink.addStroke(stroke.build());
            }
        } catch (JSONException e) {
            call.reject("Bad strokes: " + e.getMessage());
            return;
        }
        String key = call.getString("language", "en-US");
        DigitalInkRecognizer recognizer = recognizers.get(key);
        if (recognizer == null) {
            recognizer = DigitalInkRecognition.getClient(DigitalInkRecognizerOptions.builder(m).build());
            recognizers.put(key, recognizer);
        }
        RecognitionContext.Builder context = RecognitionContext.builder().setPreContext(call.getString("preContext", ""));
        Double width = call.getDouble("width");
        Double height = call.getDouble("height");
        if (width != null && height != null && width > 0 && height > 0) {
            context.setWritingArea(new WritingArea(width.floatValue(), height.floatValue()));
        }
        recognizer.recognize(ink.build(), context.build())
            .addOnSuccessListener(result -> {
                JSArray list = new JSArray();
                for (RecognitionCandidate c : result.getCandidates()) {
                    JSObject o = new JSObject();
                    o.put("text", c.getText());
                    Float score = c.getScore();
                    if (score != null) o.put("score", score.doubleValue());
                    list.put(o);
                }
                JSObject out = new JSObject();
                out.put("candidates", list);
                call.resolve(out);
            })
            .addOnFailureListener(e -> call.reject(String.valueOf(e.getMessage())));
    }

    @Override
    protected void handleOnDestroy() {
        for (DigitalInkRecognizer r : recognizers.values()) r.close();
        recognizers.clear();
    }
}
