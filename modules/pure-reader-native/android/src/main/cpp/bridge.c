#include "pure_reader.h"
#include <jni.h>
#include <stdlib.h>
#include <string.h>
#include <limits.h>

// One application-scoped Kotlin singleton, never an Activity. The Rust worker
// callbacks may run long after React has dropped its current module instance.
static JavaVM *vm;
static jobject bridge;
static jmethodID emit_event, lookup;

static JNIEnv *attach(int *attached) {
    JNIEnv *env = NULL;
    *attached = (*vm)->GetEnv(vm, (void **)&env, JNI_VERSION_1_6) == JNI_EDETACHED;
    if (*attached && (*vm)->AttachCurrentThread(vm, &env, NULL) != JNI_OK) return NULL;
    return env;
}

// JNI modified UTF-8 cannot roundtrip all book titles or passwords.
static jbyteArray bytes(JNIEnv *e, const void *p, size_t len) {
    if (!p || len > INT_MAX) return NULL;
    jbyteArray a = (*e)->NewByteArray(e, (jsize)len);
    if (a && len) (*e)->SetByteArrayRegion(e, a, 0, (jsize)len, p);
    return a;
}
static jbyteArray utf(JNIEnv *e, const char *p) {
    return p ? bytes(e,p,strlen(p)) : NULL;
}
static char *copy(JNIEnv *e, jbyteArray a) {
    if (!a) return NULL;
    jsize n = (*e)->GetArrayLength(e,a);
    char *p = malloc((size_t)n + 1);
    if (!p) return NULL;
    (*e)->GetByteArrayRegion(e,a,0,n,(jbyte *)p);
    p[n] = 0;
    return p;
}
static jbyteArray result(JNIEnv *e, char *p) {
    jbyteArray a = utf(e,p);
    pr_string_free(p);
    return a;
}
static void event(void *ctx,const char *name) {
    int attached;
    JNIEnv *e = attach(&attached);
    if (!e) return;
    if ((*e)->PushLocalFrame(e,8) == 0) {
        (*e)->CallVoidMethod(e,bridge,emit_event,utf(e,name));
        (*e)->PopLocalFrame(e,NULL);
    }
    if ((*e)->ExceptionCheck(e)) (*e)->ExceptionClear(e);
    if (attached) (*vm)->DetachCurrentThread(vm);
}
static char *secret(void *ctx,const char *op,const char *key,const char *value) {
    int attached;
    JNIEnv *e = attach(&attached);
    if (!e) return NULL;
    char *reply = NULL;
    if ((*e)->PushLocalFrame(e,12) == 0) {
        jbyteArray a = (*e)->CallObjectMethod(e,bridge,lookup,utf(e,op),utf(e,key),utf(e,value));
        if (!(*e)->ExceptionCheck(e)) reply = copy(e,a);
        (*e)->PopLocalFrame(e,NULL);
    }
    if ((*e)->ExceptionCheck(e)) (*e)->ExceptionClear(e);
    if (attached) (*vm)->DetachCurrentThread(vm);
    return reply;
}
#define JNI(name) Java_com_purereader_host_ReaderBridge_##name
JNIEXPORT jbyteArray JNICALL JNI(open)(JNIEnv *e,jobject self,jbyteArray root,jbyteArray device) {
    if (!bridge) {
        jclass cls = (*e)->GetObjectClass(e,self);
        (*e)->GetJavaVM(e,&vm);
        emit_event = (*e)->GetMethodID(e,cls,"event","([B)V");
        lookup = (*e)->GetMethodID(e,cls,"secret","([B[B[B)[B");
        if (!emit_event || !lookup) return NULL;
        bridge = (*e)->NewGlobalRef(e,self);
    }
    char *r = copy(e,root), *d = copy(e,device);
    char *v = pr_open(r,d,event,secret,NULL);
    free(r); free(d);
    return result(e,v);
}
JNIEXPORT jbyteArray JNICALL JNI(call)(JNIEnv *e,jobject self,jlong handle,jbyteArray name,jbyteArray args) {
    char *n = copy(e,name), *a = copy(e,args);
    char *v = pr_call(handle,n,a);
    free(n); free(a);
    return result(e,v);
}
JNIEXPORT jbyteArray JNICALL JNI(foreground)(JNIEnv *e,jobject self,jlong handle,jboolean active) {
    return result(e,pr_set_foreground(handle,active));
}
JNIEXPORT void JNICALL JNI(close)(JNIEnv *e,jobject self,jlong handle) {
    pr_close(handle);
}
JNIEXPORT jobject JNICALL JNI(resource)(JNIEnv *e,jobject self,jlong handle,jbyteArray ask) {
    char *json = copy(e,ask);
    PrResource *r = pr_resource(handle,json);
    free(json);
    if (!r) return NULL;
    jclass cls = (*e)->FindClass(e,"com/purereader/host/ReaderBridge$Resource");
    jmethodID ctor = cls ? (*e)->GetMethodID(e,cls,"<init>","(I[B[B)V") : NULL;
    jobject reply = ctor ? (*e)->NewObject(e,cls,ctor,r->status,utf(e,r->headers_json),bytes(e,r->data,r->length)) : NULL;
    pr_resource_free(r);
    return reply;
}
