const express = require("express");
const cors = require("cors");
const bcrypt = require("bcrypt");
const crypto = require("crypto");
const multer = require("multer");
const nodemailer = require("nodemailer");
const puppeteer = require("puppeteer");
const fs = require("fs");
const path = require("path");
const {
    enviarRecordatoriosCompromisos
} = require("../services/compromisoReminderService");
const {
    enviarNotificacionNuevaEvaluacion,
    enviarRecordatoriosEvaluaciones
} = require("../services/evaluacionReminderService");

const db = require("./db");

const {
    VALORES_LIKERT_VALIDOS,
    PUNTAJE_LIKERT
} = require("./evaluacionesCatalogo");

db.getConnection()
    .then(connection => {

        console.log("=================================");
        console.log("MYSQL CONECTADO CORRECTAMENTE");
        console.log("Servidor:", process.env.DB_HOST);
        console.log("Base de datos:", process.env.DB_NAME);
        console.log("=================================");

        connection.release();

    })
    .catch(error => {

        console.error("=================================");
        console.error("ERROR DE CONEXIÓN MYSQL");
        console.error(error);
        console.error("=================================");

    });


/* =========================================================
   SERVIDOR
   ========================================================= */

const app =
    express();

const PORT =
    process.env.PORT || 3000;


/* =========================================================
   CORREO ELECTRÓNICO
   ========================================================= */

function crearTransportadorCorreo() {

    const host =
        String(process.env.SMTP_HOST || "").trim();

    const port =
        Number(process.env.SMTP_PORT || 465);

    const secure =
        String(process.env.SMTP_SECURE || "true").toLowerCase() === "true";

    const user =
        String(process.env.SMTP_USER || "").trim();

    const password =
        String(process.env.SMTP_PASSWORD || "");

    if (!host || !user || !password) {
        throw new Error(
            "El servicio de correo no está configurado. Revisa SMTP_HOST, SMTP_USER y SMTP_PASSWORD en .env."
        );
    }

    return nodemailer.createTransport({
        host,
        port,
        secure,
        auth: {
            user,
            pass: password
        }
    });

}

function buscarNavegadoresParaPDF() {
    const candidatos = [
        process.env.PUPPETEER_EXECUTABLE_PATH,
        process.env.CHROME_EXECUTABLE_PATH
    ];

    try {
        candidatos.push(puppeteer.executablePath());
    } catch (error) {
        // Puppeteer puede no tener su navegador descargado; se buscan instalaciones del sistema.
    }

    if (process.platform === "win32") {
        const carpetas = [
            process.env.ProgramFiles,
            process.env["ProgramFiles(x86)"],
            process.env.LOCALAPPDATA
        ].filter(Boolean);

        for (const carpeta of carpetas) {
            candidatos.push(
                path.join(carpeta, "Google", "Chrome", "Application", "chrome.exe"),
                path.join(carpeta, "Microsoft", "Edge", "Application", "msedge.exe")
            );
        }
    } else if (process.platform === "darwin") {
        candidatos.push(
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
        );
    } else {
        candidatos.push(
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/usr/bin/microsoft-edge"
        );
    }

    return candidatos.filter((candidato, indice) =>
        candidatos.indexOf(candidato) === indice &&
        typeof candidato === "string" && candidato.trim() && fs.existsSync(candidato)
    );
}

/* =========================================================
   NOTIFICAR NUEVA INNOVACIÓN
   ---------------------------------------------------------
   Envía:
   1. Correo al usuario que registró la innovación.
   2. Correo al líder del departamento del usuario.
   ========================================================= */

async function notificarNuevaInnovacion(
    usuarioId,
    nombreInnovacion
) {

    try {

        /* =====================================================
           OBTENER USUARIO
           ===================================================== */

        const [usuarios] =
            await db.execute(
                `
                SELECT
                    id,
                    nombre,
                    departamento,
                    correo_electronico
                FROM usuarios
                WHERE
                    id = ?
                    AND activo = 1
                LIMIT 1
                `,
                [
                    usuarioId
                ]
            );


        if (usuarios.length === 0) {

            console.warn(
                "No se encontró el usuario para enviar la notificación de innovación."
            );

            return;

        }


        const usuario =
            usuarios[0];


        /* =====================================================
           OBTENER LÍDER DEL DEPARTAMENTO
           ===================================================== */

        const [lideres] =
            await db.execute(
                `
                SELECT
                    id,
                    nombre,
                    correo_electronico
                FROM usuarios
                WHERE
                    departamento = ?
                    AND rol = 'lider'
                    AND activo = 1
                    AND correo_electronico IS NOT NULL
                    AND TRIM(correo_electronico) <> ''
                ORDER BY id ASC
                `,
                [
                    usuario.departamento
                ]
            );


        const transporter =
            crearTransportadorCorreo();


        const from =
            String(
                process.env.SMTP_FROM ||
                process.env.SMTP_USER
            ).trim();


        /* =====================================================
           CORREO AL USUARIO
           ===================================================== */

        if (
            usuario.correo_electronico &&
            String(
                usuario.correo_electronico
            ).trim() !== ""
        ) {

            try {

                await transporter.sendMail({

                    from,

                    to:
                        usuario.correo_electronico,

                    subject:
                        "Innovación enviada para revisión",

                    text:
                        `Hola ${usuario.nombre},\n\n` +

                        `Tu innovación "${nombreInnovacion}" ` +
                        `ha sido registrada correctamente y enviada ` +
                        `para su revisión y validación.\n\n` +

                        `Una vez realizada la validación correspondiente, ` +
                        `podrás consultar el resultado en FLOW.\n\n` +

                        `Saludos,\n` +
                        `Sistema FLOW`

                });


                console.log(
                    `✓ Notificación de innovación enviada al usuario: ${usuario.correo_electronico}`
                );

            }
            catch (error) {

                console.error(
                    `✗ No se pudo enviar la notificación al usuario ${usuario.correo_electronico}:`,
                    error.message
                );

            }

        }


        /* =====================================================
           CORREO AL LÍDER
           ===================================================== */

        for (
            const lider
            of lideres
        ) {

            try {

                await transporter.sendMail({

                    from,

                    to:
                        lider.correo_electronico,

                    subject:
                        "Nueva innovación pendiente de validación",

                    text:
                        `Hola ${lider.nombre},\n\n` +

                        `Se ha registrado una nueva innovación ` +
                        `titulada "${nombreInnovacion}", ` +
                        `correspondiente a tu departamento.\n\n` +

                        `La innovación se encuentra pendiente ` +
                        `de tu revisión y validación. ` +
                        `Te solicitamos ingresar a FLOW para ` +
                        `consultar la información y realizar ` +
                        `la validación correspondiente.\n\n` +

                        `Saludos,\n` +
                        `Sistema FLOW`

                });


                console.log(
                    `✓ Notificación de innovación enviada al líder: ${lider.correo_electronico}`
                );

            }
            catch (error) {

                console.error(
                    `✗ No se pudo enviar la notificación al líder ${lider.correo_electronico}:`,
                    error.message
                );

            }

        }

    }
    catch (error) {

        /*
         * El error de correo NO debe provocar que
         * la innovación se considere fallida.
         *
         * La innovación ya fue guardada en BD.
         */

        console.error(
            "ERROR EN NOTIFICACIONES DE INNOVACIÓN:",
            error
        );

    }

}


function nombreArchivoSeguro(valor) {

    return String(valor || "reunion-flow")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-zA-Z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .substring(0, 100) || "reunion-flow";

}


/* =========================================================
   MIDDLEWARE
   ========================================================= */

app.use(
    cors()
);

app.use(
    express.json({
        limit: "5mb"
    })
);


/* =========================================================
   FORMATOS PERMITIDOS EN SUBIDAS
   ---------------------------------------------------------
   El frontend ya convierte las imágenes a WebP y las reduce
   (ver js/utils/normalizarImagen.js), pero el servidor no
   confía en eso ni en el mimetype que manda el navegador (se
   puede falsificar): revisa la firma real del archivo (sus
   primeros bytes). Así se rechazan SVG (pueden traer scripts),
   HEIC (Chrome/Edge no los muestran) y archivos renombrados.
   ========================================================= */

const TIPOS_IMAGEN_PERMITIDOS = [
    "image/jpeg",
    "image/png",
    "image/webp"
];


function detectarTipoArchivo(
    buffer
) {

    if (
        !buffer ||
        buffer.length < 12
    ) {

        return null;

    }


    if (
        buffer[0] === 0xff &&
        buffer[1] === 0xd8 &&
        buffer[2] === 0xff
    ) {

        return "image/jpeg";

    }


    if (
        buffer
            .subarray(0, 8)
            .equals(
                Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
            )
    ) {

        return "image/png";

    }


    if (
        buffer.toString("ascii", 0, 4) === "RIFF" &&
        buffer.toString("ascii", 8, 12) === "WEBP"
    ) {

        return "image/webp";

    }


    if (
        buffer.toString("ascii", 0, 5) === "%PDF-"
    ) {

        return "application/pdf";

    }


    return null;

}


/* =========================================================
   EVIDENCIA DE INNOVACIONES (PDF / WORD / EXCEL)
   ---------------------------------------------------------
   Igual que con las imágenes, el tipo se decide por la firma
   real del archivo y no por el mimetype del navegador. Word y
   Excel no tienen firma propia: .docx/.xlsx son ZIP ("PK") y
   .doc/.xls son OLE2, así que la firma se cruza con la
   extensión. Devuelve el MIME a guardar, o null si no es
   un formato permitido.
   ========================================================= */

const FIRMA_ZIP =
    Buffer.from([0x50, 0x4b, 0x03, 0x04]);

const FIRMA_OLE2 =
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

const TIPOS_EVIDENCIA_OFFICE = {
    ".docx": {
        firma: FIRMA_ZIP,
        mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    },
    ".xlsx": {
        firma: FIRMA_ZIP,
        mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    },
    ".doc": {
        firma: FIRMA_OLE2,
        mime: "application/msword"
    },
    ".xls": {
        firma: FIRMA_OLE2,
        mime: "application/vnd.ms-excel"
    }
};


function detectarTipoEvidenciaArchivo(
    archivo
) {

    if (
        detectarTipoArchivo(
            archivo.buffer
        ) === "application/pdf"
    ) {

        return "application/pdf";

    }


    const extension =
        path
            .extname(
                archivo.originalname || ""
            )
            .toLowerCase();

    const tipoOffice =
        TIPOS_EVIDENCIA_OFFICE[extension];

    if (
        tipoOffice &&
        archivo.buffer &&
        archivo.buffer
            .subarray(0, tipoOffice.firma.length)
            .equals(
                tipoOffice.firma
            )
    ) {

        return tipoOffice.mime;

    }


    return null;

}


/* =========================================================
   ENVIAR UN ARCHIVO GUARDADO EN MySQL
   ---------------------------------------------------------
   nosniff evita que el navegador "adivine" otro tipo (p. ej.
   HTML) a partir del contenido. Solo imágenes y PDF se
   muestran en línea; cualquier otro tipo (Word, Excel o un
   tipo raro guardado antes de validar firmas) se descarga.
   ========================================================= */

const TIPOS_MOSTRABLES_EN_LINEA = [
    ...TIPOS_IMAGEN_PERMITIDOS,
    "application/pdf"
];


function enviarArchivoGuardado(
    res,
    archivo
) {

    const enLinea =
        TIPOS_MOSTRABLES_EN_LINEA.includes(
            archivo.tipo_mime
        );

    res.set(
        "Content-Type",
        archivo.tipo_mime ||
        "application/octet-stream"
    );

    res.set(
        "X-Content-Type-Options",
        "nosniff"
    );

    res.set(
        "Content-Disposition",
        `${enLinea ? "inline" : "attachment"}; filename="${encodeURIComponent(archivo.nombre_original)}"`
    );

    return res.send(
        archivo.contenido
    );

}


/* =========================================================
   ARCHIVOS SUBIDOS (INNOVACIONES)
   ---------------------------------------------------------
   Se guardan como BLOB en MySQL (tabla innovacion_archivos)
   en vez de en disco: así son visibles desde cualquier
   máquina, ya que todos comparten el mismo MySQL pero cada
   quien corre su propio backend local.
   ========================================================= */

const uploadInnovacion =
    multer({

        storage:
            multer.memoryStorage(),

        limits: {
            fileSize:
                15 * 1024 * 1024
        },

        /*
         * Solo las imágenes de evidencia se restringen; el
         * archivo de evidencia (PDF/Word/Excel) no cambia.
         */
        fileFilter:
            (req, file, cb) => {

                if (
                    file.fieldname === "evidenciaImagenes" &&
                    !TIPOS_IMAGEN_PERMITIDOS.includes(file.mimetype)
                ) {

                    return cb(
                        new Error(
                            "Las imágenes de evidencia deben ser JPG, PNG o WebP."
                        )
                    );

                }

                cb(null, true);

            }

    });


/* =========================================================
   ARCHIVOS SUBIDOS (ENLACES DE COMPETITIVIDAD)
   ---------------------------------------------------------
   Mismo patrón que innovaciones: BLOB en MySQL. Solo se
   permiten imágenes o PDF, hasta 10 MB.
   ========================================================= */

const uploadEnlaceArchivo =
    multer({

        storage:
            multer.memoryStorage(),

        limits: {
            fileSize:
                10 * 1024 * 1024
        },

        fileFilter:
            (req, file, cb) => {

                const permitido =
                    TIPOS_IMAGEN_PERMITIDOS.includes(file.mimetype) ||
                    file.mimetype === "application/pdf";

                if (!permitido) {

                    return cb(
                        new Error(
                            "Solo se permiten imágenes JPG, PNG, WebP o archivos PDF."
                        )
                    );

                }

                cb(null, true);

            }

    });


/* =========================================================
   ARCHIVOS SUBIDOS (FOTO DE PERFIL)
   ---------------------------------------------------------
   Mismo patrón: BLOB en MySQL, en la propia tabla usuarios
   (columnas foto_mime / foto_contenido). Solo imágenes.
   ========================================================= */

const uploadFotoPerfil =
    multer({

        storage:
            multer.memoryStorage(),

        limits: {
            fileSize:
                5 * 1024 * 1024
        },

        fileFilter:
            (req, file, cb) => {

                const permitido =
                    TIPOS_IMAGEN_PERMITIDOS.includes(file.mimetype);

                if (!permitido) {

                    return cb(
                        new Error(
                            "Solo se permiten imágenes JPG, PNG o WebP."
                        )
                    );

                }

                cb(null, true);

            }

    });


/* =========================================================
   IDENTIFICAR AL USUARIO QUE HACE LA PETICIÓN
   ---------------------------------------------------------
   No hay tokens de sesión: el frontend manda quién es en el
   encabezado X-Usuario-Id (ver auth.service.js). Esto no es
   a prueba de manipulación deliberada, pero ya evita que
   cualquiera vea datos ajenos con solo abrir la vista —
   antes ninguna ruta validaba nada.
   ========================================================= */

async function obtenerUsuarioSolicitante(req) {

    const usuarioId =
        Number(
            req.get("X-Usuario-Id")
        );

    if (!usuarioId) {

        return null;

    }

    const [filas] =
        await db.execute(
            `
            SELECT id, nombre, area, departamento, rol, activo
            FROM usuarios
            WHERE id = ?
            LIMIT 1
            `,
            [
                usuarioId
            ]
        );

    if (
        filas.length === 0 ||
        Number(filas[0].activo) !== 1
    ) {

        return null;

    }

    return filas[0];

}


function esAdmin(usuarioSolicitante) {

    return usuarioSolicitante?.rol === "administrador";

}


function respuestaSinPermiso(res) {

    return res
        .status(403)
        .json({

            ok: false,

            mensaje:
                "No tienes permiso para realizar esta acción."

        });

}


/* =========================================================
   ALCANCE DE REUNIONES POR DEPARTAMENTO
   ---------------------------------------------------------
   administrador ve todas (y usa los filtros del historial
   para acotar). lider y operador solo ven reuniones de su
   propio departamento, más las que ellos crearon o en las
   que están como participantes (aunque sean de otro
   departamento, si los invitaron). Las reuniones viejas sin
   DepartamentoId se asignan al departamento de su creador.
   ========================================================= */

function filtroAlcanceReuniones(usuarioSolicitante) {

    if (esAdmin(usuarioSolicitante)) {

        return {
            sql: "",
            parametros: []
        };

    }


    return {

        sql: `
            AND (
                r.DepartamentoId = (
                    SELECT sAlcance.SubsidiaryId
                    FROM subsidiaries sAlcance
                    WHERE TRIM(sAlcance.SubsidiaryName) = TRIM(?)
                    LIMIT 1
                )
                OR (
                    r.DepartamentoId IS NULL
                    AND EXISTS (
                        SELECT 1
                        FROM usuarios uAlcance
                        WHERE
                            uAlcance.id = r.UsuarioCreadorId
                            AND TRIM(uAlcance.departamento) = TRIM(?)
                    )
                )
                OR r.UsuarioCreadorId = ?
                OR EXISTS (
                    SELECT 1
                    FROM reunion_participantes rpAlcance
                    WHERE
                        rpAlcance.ReunionId = r.ReunionId
                        AND rpAlcance.UsuarioId = ?
                )
            )
        `,

        parametros: [
            usuarioSolicitante.departamento || "",
            usuarioSolicitante.departamento || "",
            usuarioSolicitante.id,
            usuarioSolicitante.id
        ]

    };

}


/*
 * Para rutas de una reunión específica (/api/reuniones/:id/...).
 * Responde 401/403 por su cuenta y regresa false si no hay
 * acceso; el handler solo debe hacer "return". Una reunión
 * inexistente también da 403 a quien no es administrador,
 * para no revelar qué IDs existen en otros departamentos.
 */
async function validarAccesoReunion(
    req,
    res,
    reunionId
) {

    const usuarioSolicitante =
        await obtenerUsuarioSolicitante(req);

    if (!usuarioSolicitante) {

        res
            .status(401)
            .json({

                ok: false,

                mensaje:
                    "No fue posible identificar al usuario."

            });

        return false;

    }


    if (esAdmin(usuarioSolicitante)) {

        return true;

    }


    const filtro =
        filtroAlcanceReuniones(
            usuarioSolicitante
        );

    const [rows] =
        await db.execute(
            `
            SELECT r.ReunionId
            FROM reuniones r
            WHERE r.ReunionId = ?
            ${filtro.sql}
            LIMIT 1
            `,
            [
                reunionId,
                ...filtro.parametros
            ]
        );


    if (rows.length === 0) {

        respuestaSinPermiso(res);

        return false;

    }


    return true;

}


/* =========================================================
   PRUEBA DEL SERVIDOR
   ========================================================= */

app.get(
    "/api",
    (req, res) => {

        res.json({
            ok: true,
            mensaje:
                "Servidor FLOW funcionando correctamente.",
            fecha:
                new Date().toISOString()
        });

    }
);


/* =========================================================
   REGISTRAR USUARIO
   ========================================================= */

app.post(
    "/api/usuarios",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!esAdmin(usuarioSolicitante)) {

                return respuestaSinPermiso(res);

            }


            const {
                nombre,
                departamento,
                area,
                correo_electronico,
                password
            } = req.body;


            /* =============================================
               VALIDACIÓN
               ============================================= */

            if (
                !nombre ||
                !departamento ||
                !area ||
                !correo_electronico ||
                !password
            ) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje:
                            "Todos los campos son obligatorios."
                    });

            }


            /* =============================================
               VALIDAR CORREO EXISTENTE
               ============================================= */

            const [existentes] =
                await db.execute(
                    `
                    SELECT
                        id
                    FROM usuarios
                    WHERE correo_electronico = ?
                    LIMIT 1
                    `,
                    [
                        correo_electronico
                    ]
                );


            if (
                existentes.length > 0
            ) {

                return res
                    .status(409)
                    .json({
                        ok: false,
                        mensaje:
                            "Ya existe un usuario con ese correo electrónico."
                    });

            }


            /* =============================================
               ENCRIPTAR CONTRASEÑA
               ============================================= */

            const passwordHash =
                await bcrypt.hash(
                    password,
                    10
                );


            /* =============================================
               INSERTAR USUARIO
               ============================================= */

            const [resultado] =
                await db.execute(
                    `
                    INSERT INTO usuarios
                    (
                        nombre,
                        departamento,
                        area,
                        correo_electronico,
                        password_hash,
                        activo
                    )
                    VALUES
                    (
                        ?,
                        ?,
                        ?,
                        ?,
                        ?,
                        1
                    )
                    `,
                    [
                        nombre,
                        departamento,
                        area,
                        correo_electronico,
                        passwordHash
                    ]
                );


            /* =============================================
               RESPUESTA
               ============================================= */

            return res
                .status(201)
                .json({

                    ok: true,

                    mensaje:
                        "Usuario registrado correctamente.",

                    usuario: {

                        id:
                            resultado.insertId,

                        nombre,

                        departamento,

                        area,

                        correo_electronico

                    }

                });


        }
        catch (error) {

            console.error(
                "ERROR AL REGISTRAR USUARIO:"
            );

            console.error(
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "Error interno al registrar el usuario.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   INICIAR SESIÓN
   ========================================================= */

app.post(
    "/api/login",
    async (req, res) => {

        try {

            const {
                correo,
                password
            } = req.body;


            /* =============================================
               VALIDACIÓN
               ============================================= */

            if (
                !correo ||
                !password
            ) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "Correo y contraseña son obligatorios."

                    });

            }


            /* =============================================
               BUSCAR USUARIO
               ============================================= */

            const [usuarios] =
                await db.execute(
                    `
                    SELECT
                        id,
                        nombre,
                        departamento,
                        area,
                        rol,
                        correo_electronico,
                        password_hash,
                        activo,
                        (foto_contenido IS NOT NULL) AS tieneFoto
                    FROM usuarios
                    WHERE correo_electronico = ?
                    LIMIT 1
                    `,
                    [
                        correo.trim()
                    ]
                );


            /* =============================================
               USUARIO NO EXISTE
               ============================================= */

            if (
                usuarios.length === 0
            ) {

                return res
                    .status(401)
                    .json({

                        ok: false,

                        mensaje:
                            "Correo o contraseña incorrectos."

                    });

            }


            const usuario =
                usuarios[0];


            /* =============================================
               VALIDAR USUARIO ACTIVO
               ============================================= */

            if (
                Number(
                    usuario.activo
                ) !== 1
            ) {

                return res
                    .status(403)
                    .json({

                        ok: false,

                        mensaje:
                            "El usuario se encuentra inactivo."

                    });

            }


            /* =============================================
               VALIDAR CONTRASEÑA
               ============================================= */

            const passwordCorrecta =
                await bcrypt.compare(
                    password,
                    usuario.password_hash
                );


            if (
                !passwordCorrecta
            ) {

                return res
                    .status(401)
                    .json({

                        ok: false,

                        mensaje:
                            "Correo o contraseña incorrectos."

                    });

            }


            /* =============================================
               RESPUESTA
               ============================================= */

            return res.json({

                ok: true,

                mensaje:
                    "Inicio de sesión correcto.",

                usuario: {

                    id:
                        usuario.id,

                    nombre:
                        usuario.nombre,

                    departamento:
                        usuario.departamento,

                    area:
                        usuario.area,

                    rol:
                        usuario.rol,

                    correo_electronico:
                        usuario.correo_electronico,

                    activo:
                        usuario.activo,

                    tieneFoto:
                        Boolean(usuario.tieneFoto)

                }

            });


        }
        catch (error) {

            console.error(
                "ERROR AL INICIAR SESIÓN:"
            );

            console.error(
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "Error interno al iniciar sesión.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   OBTENER USUARIOS
   ========================================================= */

app.get(
    "/api/usuarios",
    async (req, res) => {

        try {

            const [usuarios] =
                await db.execute(
                    `
                    SELECT
                        id,
                        nombre,
                        departamento,
                        area,
                        rol,
                        correo_electronico,
                        activo,
                        fecha_registro,
                        fecha_actualizacion,
                        (foto_contenido IS NOT NULL) AS tieneFoto
                    FROM usuarios
                    ORDER BY nombre
                    `
                );


            return res.json({

                ok: true,

                usuarios:
                    usuarios

            });


        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER USUARIOS:"
            );

            console.error(
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible obtener los usuarios.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   EDITAR USUARIO
   ========================================================= */

app.put(
    "/api/usuarios/:id",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!esAdmin(usuarioSolicitante)) {

                return respuestaSinPermiso(res);

            }


            const id =
                Number(
                    req.params.id
                );


            const {
                nombre,
                departamento,
                area,
                correo_electronico,
                password
            } = req.body;


            /* =================================================
               VALIDAR ID
               ================================================= */

            if (!id) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje:
                            "ID de usuario no válido."
                    });

            }


            /* =================================================
               VALIDAR CAMPOS
               ================================================= */

            if (
                !nombre ||
                !departamento ||
                !area ||
                !correo_electronico
            ) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje:
                            "Nombre, departamento, área y correo son obligatorios."
                    });

            }


            /* =================================================
               VALIDAR CORREO DUPLICADO
               ================================================= */

            const [
                existentes
            ] =
                await db.execute(
                    `
                    SELECT
                        id
                    FROM usuarios
                    WHERE
                        correo_electronico = ?
                        AND id <> ?
                    LIMIT 1
                    `,
                    [
                        correo_electronico,
                        id
                    ]
                );


            if (
                existentes.length > 0
            ) {

                return res
                    .status(409)
                    .json({
                        ok: false,
                        mensaje:
                            "Ya existe otro usuario con ese correo electrónico."
                    });

            }


            /* =================================================
               ACTUALIZAR SIN CAMBIAR CONTRASEÑA
               ================================================= */

            if (
                !password ||
                password.trim() === ""
            ) {

                await db.execute(
                    `
                    UPDATE usuarios
                    SET
                        nombre = ?,
                        departamento = ?,
                        area = ?,
                        correo_electronico = ?,
                        fecha_actualizacion = NOW()
                    WHERE id = ?
                    `,
                    [
                        nombre,
                        departamento,
                        area,
                        correo_electronico,
                        id
                    ]
                );

            }

            else {

                /* =============================================
                   GENERAR NUEVO HASH
                   ============================================= */

                const passwordHash =
                    await bcrypt.hash(
                        password,
                        10
                    );


                /* =============================================
                   ACTUALIZAR CON CONTRASEÑA
                   ============================================= */

                await db.execute(
                    `
                    UPDATE usuarios
                    SET
                        nombre = ?,
                        departamento = ?,
                        area = ?,
                        correo_electronico = ?,
                        password_hash = ?,
                        fecha_actualizacion = NOW()
                    WHERE id = ?
                    `,
                    [
                        nombre,
                        departamento,
                        area,
                        correo_electronico,
                        passwordHash,
                        id
                    ]
                );

            }


            /* =================================================
               RESPUESTA
               ================================================= */

            return res.json({

                ok: true,

                mensaje:
                    "Usuario actualizado correctamente."

            });

        }
        catch (error) {

            console.error(
                "ERROR AL EDITAR USUARIO:",
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "Error interno al actualizar el usuario.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   SUBIR FOTO DE PERFIL
   ---------------------------------------------------------
   Solo el propio usuario puede cambiar su foto.
   ========================================================= */

app.post(
    "/api/usuarios/:id/foto",
    uploadFotoPerfil.single("foto"),
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!usuarioSolicitante) {

                return res
                    .status(401)
                    .json({

                        ok: false,

                        mensaje:
                            "No fue posible identificar al usuario."

                    });

            }


            const usuarioId =
                Number(
                    req.params.id
                );

            if (usuarioSolicitante.id !== usuarioId) {

                return respuestaSinPermiso(res);

            }


            if (!req.file) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "No se recibió ninguna imagen."

                    });

            }


            const tipoReal =
                detectarTipoArchivo(
                    req.file.buffer
                );

            if (!TIPOS_IMAGEN_PERMITIDOS.includes(tipoReal)) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "La imagen no es un JPG, PNG o WebP válido."

                    });

            }


            await db.execute(
                `
                UPDATE usuarios
                SET
                    foto_mime = ?,
                    foto_contenido = ?
                WHERE id = ?
                `,
                [
                    tipoReal,
                    req.file.buffer,
                    usuarioId
                ]
            );


            return res.json({

                ok: true,

                mensaje:
                    "Foto de perfil actualizada correctamente."

            });

        }
        catch (error) {

            console.error(
                "ERROR AL SUBIR FOTO DE PERFIL:",
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible actualizar la foto de perfil.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   QUITAR FOTO DE PERFIL
   ========================================================= */

app.delete(
    "/api/usuarios/:id/foto",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!usuarioSolicitante) {

                return res
                    .status(401)
                    .json({

                        ok: false,

                        mensaje:
                            "No fue posible identificar al usuario."

                    });

            }


            const usuarioId =
                Number(
                    req.params.id
                );

            if (usuarioSolicitante.id !== usuarioId) {

                return respuestaSinPermiso(res);

            }


            await db.execute(
                `
                UPDATE usuarios
                SET
                    foto_mime = NULL,
                    foto_contenido = NULL
                WHERE id = ?
                `,
                [
                    usuarioId
                ]
            );


            return res.json({

                ok: true,

                mensaje:
                    "Foto de perfil eliminada correctamente."

            });

        }
        catch (error) {

            console.error(
                "ERROR AL QUITAR FOTO DE PERFIL:",
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible quitar la foto de perfil.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   OBTENER FOTO DE PERFIL
   ---------------------------------------------------------
   Sirve el contenido de la imagen guardada como BLOB en
   usuarios.foto_contenido.
   ========================================================= */

app.get(
    "/api/usuarios/:id/foto",
    async (req, res) => {

        try {

            const usuarioId =
                Number(
                    req.params.id
                );


            /*
             * Caché: el navegador guarda la foto y en cada uso
             * pregunta si cambió (no-cache + ETag). Primero se
             * pide solo el MD5 (lo calcula MySQL): si coincide
             * con el que ya tiene el navegador se responde 304 y
             * el BLOB no viaja desde el MySQL remoto.
             */

            const [hashRows] =
                await db.execute(
                    `
                    SELECT
                        MD5(foto_contenido) AS hash
                    FROM usuarios
                    WHERE id = ?
                    LIMIT 1
                    `,
                    [
                        usuarioId
                    ]
                );

            const hash =
                hashRows[0]?.hash;

            if (hash) {

                const etag =
                    `"${hash}"`;

                res.set(
                    "Cache-Control",
                    "private, no-cache"
                );

                res.set(
                    "ETag",
                    etag
                );

                if (req.get("If-None-Match") === etag) {

                    return res
                        .status(304)
                        .end();

                }

            }


            const [rows] =
                await db.execute(
                    `
                    SELECT
                        foto_mime,
                        foto_contenido
                    FROM usuarios
                    WHERE id = ?
                    LIMIT 1
                    `,
                    [
                        usuarioId
                    ]
                );

            if (
                rows.length === 0 ||
                !rows[0].foto_contenido
            ) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "El usuario no tiene foto de perfil."

                    });

            }


            res.set(
                "Content-Type",
                rows[0].foto_mime ||
                "application/octet-stream"
            );

            res.set(
                "X-Content-Type-Options",
                "nosniff"
            );

            return res.send(
                rows[0].foto_contenido
            );

        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER FOTO DE PERFIL:",
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible obtener la foto de perfil.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   OBTENER DEPARTAMENTOS
   ========================================================= */

app.get(
    "/api/subsidiaries",
    async (req, res) => {

        try {

            const [rows] =
                await db.execute(
                    `
                    SELECT
                        SubsidiaryId,
                        SubsidiaryName
                    FROM subsidiaries
                    ORDER BY SubsidiaryName
                    `
                );


            return res.json({

                ok: true,

                datos:
                    rows

            });


        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER DEPARTAMENTOS:"
            );

            console.error(
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible obtener los departamentos.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   OBTENER ÁREAS POR DEPARTAMENTO
   ========================================================= */

app.get(
    "/api/areas",
    async (req, res) => {

        try {

            const subsidiaryId =
                Number(
                    req.query.subsidiaryId
                );


            const [rows] =
                subsidiaryId ?
                    await db.execute(
                        `
                        SELECT
                            AreaId,
                            AreaName
                        FROM areas
                        WHERE SubsidiaryId = ?
                        ORDER BY AreaName
                        `,
                        [
                            subsidiaryId
                        ]
                    ) :
                    await db.execute(
                        `
                        SELECT
                            AreaId,
                            AreaName
                        FROM areas
                        ORDER BY AreaName
                        `
                    );


            return res.json({

                ok: true,

                datos:
                    rows

            });


        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER ÁREAS:"
            );

            console.error(
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible obtener las áreas.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   ACTUALIZAR ESTADO DEL USUARIO
   ========================================================= */

app.patch(
    "/api/usuarios/:id/estado",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!esAdmin(usuarioSolicitante)) {

                return respuestaSinPermiso(res);

            }


            const id =
                Number(req.params.id);

            const activo =
                Number(req.body.activo);


            /* =============================================
               VALIDAR ID
               ============================================= */

            if (
                !id
            ) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de usuario no válido."

                    });

            }


            /* =============================================
               VALIDAR ESTADO
               ============================================= */

            if (
                activo !== 0 &&
                activo !== 1
            ) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "El estado debe ser 0 o 1."

                    });

            }


            /* =============================================
               ACTUALIZAR MYSQL
               ============================================= */

            const [resultado] =
                await db.execute(
                    `
                    UPDATE usuarios
                    SET
                        activo = ?,
                        fecha_actualizacion = NOW()
                    WHERE id = ?
                    `,
                    [
                        activo,
                        id
                    ]
                );


            /* =============================================
               USUARIO NO ENCONTRADO
               ============================================= */

            if (
                resultado.affectedRows === 0
            ) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "Usuario no encontrado."

                    });

            }


            /* =============================================
               RESPUESTA
               ============================================= */

            return res.json({

                ok: true,

                mensaje:
                    activo === 1
                        ? "Usuario activado correctamente."
                        : "Usuario desactivado correctamente."

            });


        }
        catch (error) {

            console.error(
                "ERROR AL ACTUALIZAR ESTADO DEL USUARIO:"
            );

            console.error(
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible actualizar el estado del usuario.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   ASIGNAR ROL DE USUARIO
   ========================================================= */

const ROLES_VALIDOS = [
    "administrador",
    "lider",
    "operador"
];

app.patch(
    "/api/usuarios/:id/rol",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!esAdmin(usuarioSolicitante)) {

                return respuestaSinPermiso(res);

            }


            const id =
                Number(req.params.id);

            const rol =
                req.body.rol;


            if (!id) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de usuario no válido."

                    });

            }


            if (!ROLES_VALIDOS.includes(rol)) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "El rol debe ser administrador, lider u operador."

                    });

            }


            const [resultado] =
                await db.execute(
                    `
                    UPDATE usuarios
                    SET
                        rol = ?,
                        fecha_actualizacion = NOW()
                    WHERE id = ?
                    `,
                    [
                        rol,
                        id
                    ]
                );

            if (resultado.affectedRows === 0) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "Usuario no encontrado."

                    });

            }


            return res.json({

                ok: true,

                mensaje:
                    "Rol actualizado correctamente."

            });

        }
        catch (error) {

            console.error(
                "ERROR AL ACTUALIZAR ROL DEL USUARIO:",
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible actualizar el rol del usuario.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   CREAR REUNIÓN
   ========================================================= */

app.post(
    "/api/reuniones",
    async (req, res) => {

        try {

            const {
                titulo,
                descripcion,
                fechaInicio,
                fechaFin,
                lugar,
                estado,
                usuarioCreadorId,
                departamentoId,
                areaId,
                heredarCompromisos
            } = req.body;

            console.log(
    "POST /api/reuniones BODY:",
    req.body
);

console.log(
    "usuarioCreadorId:",
    usuarioCreadorId,
    "tipo:",
    typeof usuarioCreadorId
);


            /* =================================================
               VALIDACIONES
               ================================================= */

            if (!usuarioCreadorId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "No se recibió el usuario creador."

                    });

            }


            if (!fechaInicio) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "La fecha de inicio es obligatoria."

                    });

            }


            if (!departamentoId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "El departamento es obligatorio."

                    });

            }


            if (!areaId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "El área es obligatoria."

                    });

            }


            /* =================================================
               INSERTAR REUNIÓN
               ================================================= */
const [
    resultado
] =
    await db.execute(
        `
        INSERT INTO reuniones
        (
            Titulo,
            Descripcion,
            FechaInicio,
            FechaFin,
            Lugar,
            Estado,
            UsuarioCreadorId,
            DepartamentoId,
            AreaId
        )
        VALUES
        (
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?,
            ?
        )
        `,
        [

            titulo,

            descripcion ||
                null,

            fechaInicio ||
                null,

            fechaFin ||
                null,

            lugar ||
                null,

            estado ||
                "Programada",

            Number(
                usuarioCreadorId
            ),

            departamentoId
                ? Number(
                    departamentoId
                )
                : null,

            areaId
                ? Number(
                    areaId
                )
                : null

        ]
    );


            /* =================================================
               RESPUESTA
               ================================================= */

            return res
                .status(201)
                .json({

                    ok: true,

                    ReunionId:
                        resultado.insertId,

                    mensaje:
                        "Reunión creada correctamente."

                });

        }
        catch (error) {

            console.error(
                "ERROR AL CREAR REUNIÓN:"
            );

            console.error(
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible crear la reunión.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   OBTENER REUNIONES PROGRAMADAS
   ========================================================= */

/* =========================================================
   ADJUNTAR PARTICIPANTES (CON FOTO) A UNA LISTA DE REUNIONES
   ---------------------------------------------------------
   Usado por /api/reuniones/programadas y /historial para
   poder pintar las fichas de avatar de cada tarjeta y para
   filtrar por nombre de participante.
   ========================================================= */

async function adjuntarParticipantesAReuniones(
    reuniones
) {

    const reunionIds =
        reuniones.map(
            reunion =>
                reunion.ReunionId
        );


    if (reunionIds.length === 0) {

        return reuniones;

    }


    const placeholders =
        reunionIds
            .map(() => "?")
            .join(",");


    const [
        filas
    ] =
        await db.execute(
            `
            SELECT
                rp.ReunionId,
                rp.UsuarioId,
                rp.Asistio,
                rp.Rol,
                u.nombre,
                (u.foto_contenido IS NOT NULL) AS tieneFoto

            FROM reunion_participantes rp

            INNER JOIN usuarios u
                ON u.id =
                   rp.UsuarioId

            WHERE
                rp.ReunionId IN (${placeholders})

            ORDER BY
                u.nombre
            `,
            reunionIds
        );


    const porReunion =
        {};


    filas.forEach(
        fila => {

            if (!porReunion[fila.ReunionId]) {

                porReunion[fila.ReunionId] =
                    [];

            }


            porReunion[fila.ReunionId].push({

                id:
                    Number(
                        fila.UsuarioId
                    ),

                nombre:
                    fila.nombre,

                Asistio:
                    fila.Asistio,

                Rol:
                    fila.Rol,

                tieneFoto:
                    Boolean(
                        fila.tieneFoto
                    )

            });

        }
    );


    reuniones.forEach(
        reunion => {

            reunion.Participantes =
                porReunion[reunion.ReunionId] ||
                [];

        }
    );


    return reuniones;

}


app.get(
    "/api/reuniones/programadas",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!usuarioSolicitante) {

                return res
                    .status(401)
                    .json({

                        ok: false,

                        mensaje:
                            "No fue posible identificar al usuario."

                    });

            }


            const alcance =
                filtroAlcanceReuniones(
                    usuarioSolicitante
                );


            const [
                reuniones
            ] =
                await db.execute(
                    `
                    SELECT
                        r.ReunionId,
                        r.Titulo,
                        r.Descripcion,
                        r.FechaInicio,
                        r.FechaFin,
                        r.Lugar,
                        r.Estado,
                        r.UsuarioCreadorId,
                        r.FechaRegistro,

                        r.DepartamentoId,
                        s.SubsidiaryName AS Departamento,

                        r.AreaId,
                        a.AreaName AS Area,

                        u.nombre AS CreadorNombre,

                        COUNT(
                            DISTINCT rp.ReunionParticipanteId
                        ) AS TotalParticipantes

                    FROM reuniones r

                    LEFT JOIN reunion_participantes rp
                        ON rp.ReunionId =
                           r.ReunionId

                    LEFT JOIN subsidiaries s
                        ON s.SubsidiaryId =
                           r.DepartamentoId

                    LEFT JOIN areas a
                        ON a.AreaId =
                           r.AreaId

                    LEFT JOIN usuarios u
                        ON u.id =
                           r.UsuarioCreadorId

                    WHERE
                        r.Estado IN ('Programada', 'En curso')

                        ${alcance.sql}

                    GROUP BY
                        r.ReunionId,
                        r.Titulo,
                        r.Descripcion,
                        r.FechaInicio,
                        r.FechaFin,
                        r.Lugar,
                        r.Estado,
                        r.UsuarioCreadorId,
                        r.FechaRegistro,
                        r.DepartamentoId,
                        s.SubsidiaryName,
                        r.AreaId,
                        a.AreaName,
                        u.nombre

                    ORDER BY
                        r.FechaInicio ASC
                    `,
                    alcance.parametros
                );


            await adjuntarParticipantesAReuniones(
                reuniones
            );


            return res.json({

                ok: true,

                reuniones:
                    reuniones

            });

        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER REUNIONES PROGRAMADAS:",
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible obtener las reuniones programadas.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   CATÁLOGO DE SERVICIOS
   ========================================================= */

async function verificarAdministradorServicios(req, res) {
    const usuario = await obtenerUsuarioSolicitante(req);
    if (!usuario) {
        res.status(401).json({ ok: false, mensaje: "No fue posible identificar al usuario." });
        return false;
    }
    if (!esAdmin(usuario)) {
        respuestaSinPermiso(res);
        return false;
    }
    return true;
}

// Oficinas Generales corresponde a SubsidiaryId 30 y requiere área.
function serviciosRequierenArea(departamento) {
    return String(departamento || "").trim().toLocaleLowerCase("es-MX") === "oficinas generales";
}

app.get("/api/servicios/opciones", async (req, res) => {
    try {
        if (!await verificarAdministradorServicios(req, res)) return;
        const departamento = String(req.query.departamento || "").trim();
        if (!departamento) {
            const [filas] = await db.execute(
                `SELECT DISTINCT TRIM(departamento) AS departamento
                 FROM usuarios
                 WHERE activo = 1 AND departamento IS NOT NULL AND TRIM(departamento) <> ''
                 ORDER BY departamento`
            );
            return res.json({ ok: true, departamentos: filas.map((fila) => fila.departamento) });
        }
        const [filas] = await db.execute(
            `SELECT DISTINCT TRIM(area) AS area
             FROM usuarios
             WHERE activo = 1 AND TRIM(departamento) = ?
               AND area IS NOT NULL AND TRIM(area) <> ''
             ORDER BY area`, [departamento]
        );
        return res.json({
            ok: true,
            areas: filas.map((fila) => fila.area),
            requiereArea: serviciosRequierenArea(departamento)
        });
    } catch (error) {
        console.error("Error al cargar opciones del catálogo de servicios:", error);
        return res.status(500).json({ ok: false, mensaje: "No fue posible cargar departamentos y áreas." });
    }
});

app.get("/api/servicios", async (req, res) => {
    try {
        if (!await verificarAdministradorServicios(req, res)) return;
        const departamento = String(req.query.departamento || "").trim();
        const area = String(req.query.area || "").trim();
        const activo = req.query.estado === "inactivo" ? 0 : 1;
        if (!departamento || (serviciosRequierenArea(departamento) && !area)) {
            return res.status(400).json({ ok: false, mensaje: "Selecciona departamento y el área requerida." });
        }
        const [servicios] = await db.execute(
            `SELECT id, nombre, departamento, area, activo
             FROM servicios_catalogo
             WHERE departamento = ? AND (? = '' OR area = ?) AND activo = ?
             ORDER BY id ASC`, [departamento, area, area, activo]
        );
        return res.json({ ok: true, servicios });
    } catch (error) {
        console.error("Error al consultar el catálogo de servicios:", error);
        return res.status(500).json({ ok: false, mensaje: "No fue posible consultar los servicios. Verifica que exista la tabla servicios_catalogo." });
    }
});

app.post("/api/servicios", async (req, res) => {
    try {
        if (!await verificarAdministradorServicios(req, res)) return;
        const departamento = String(req.body.departamento || "").trim();
        const area = String(req.body.area || "").trim();
        const nombre = String(req.body.nombre || "").trim();
        const requiereArea = serviciosRequierenArea(departamento);
        if (!departamento || (requiereArea && !area) || !nombre || nombre.length > 150) {
            return res.status(400).json({ ok: false, mensaje: "Indica departamento, el área requerida y un nombre de servicio de hasta 150 caracteres." });
        }
        const [departamentoExiste] = await db.execute(
            `SELECT 1 FROM usuarios WHERE activo = 1 AND TRIM(departamento) = ? LIMIT 1`,
            [departamento]
        );
        if (!departamentoExiste.length) return res.status(400).json({ ok: false, mensaje: "El departamento seleccionado no es válido." });
        if (area) {
            const [areaExiste] = await db.execute(
                `SELECT 1 FROM usuarios
                 WHERE activo = 1 AND TRIM(departamento) = ? AND TRIM(area) = ? LIMIT 1`,
                [departamento, area]
            );
            if (!areaExiste.length) return res.status(400).json({ ok: false, mensaje: "El área no corresponde al departamento seleccionado." });
        }
        const [duplicado] = await db.execute(
            `SELECT id FROM servicios_catalogo
             WHERE departamento = ? AND area = ? AND activo = 1 AND LOWER(nombre) = LOWER(?) LIMIT 1`,
            [departamento, area, nombre]
        );
        if (duplicado.length) return res.status(409).json({ ok: false, mensaje: "Ya existe un servicio con ese nombre en el área." });
        const [result] = await db.execute(
            `INSERT INTO servicios_catalogo (departamento, area, nombre, activo)
             VALUES (?, ?, ?, 1)`, [departamento, area, nombre]
        );
        return res.status(201).json({ ok: true, id: result.insertId, mensaje: "Servicio agregado." });
    } catch (error) {
        console.error("Error al agregar servicio:", error);
        return res.status(500).json({ ok: false, mensaje: "No fue posible guardar el servicio. Verifica que exista la tabla servicios_catalogo." });
    }
});

app.delete("/api/servicios/:id", async (req, res) => {
    try {
        if (!await verificarAdministradorServicios(req, res)) return;
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ ok: false, mensaje: "Identificador de servicio inválido." });
        const [result] = await db.execute(
            `UPDATE servicios_catalogo
             SET activo = 0, fecha_eliminacion = CURRENT_TIMESTAMP
             WHERE id = ? AND activo = 1`, [id]
        );
        if (!result.affectedRows) return res.status(404).json({ ok: false, mensaje: "El servicio no existe o ya fue eliminado." });
        return res.json({ ok: true, mensaje: "Servicio eliminado del catálogo." });
    } catch (error) {
        console.error("Error al dar de baja un servicio:", error);
        return res.status(500).json({ ok: false, mensaje: "No fue posible eliminar el servicio. Verifica que exista la tabla servicios_catalogo." });
    }
});

app.patch("/api/servicios/:id/reactivar", async (req, res) => {
    try {
        if (!await verificarAdministradorServicios(req, res)) return;
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id < 1) {
            return res.status(400).json({ ok: false, mensaje: "Identificador de servicio inválido." });
        }
        const [servicioRows] = await db.execute(
            `SELECT id, departamento, area, nombre
             FROM servicios_catalogo WHERE id = ? AND activo = 0 LIMIT 1`, [id]
        );
        if (!servicioRows.length) {
            return res.status(404).json({ ok: false, mensaje: "El servicio no existe o ya está activo." });
        }
        const servicio = servicioRows[0];
        const [duplicado] = await db.execute(
            `SELECT id FROM servicios_catalogo
             WHERE departamento = ? AND area = ? AND activo = 1
               AND LOWER(nombre) = LOWER(?) LIMIT 1`,
            [servicio.departamento, servicio.area, servicio.nombre]
        );
        if (duplicado.length) {
            return res.status(409).json({
                ok: false,
                mensaje: "Ya existe un servicio activo con ese nombre en esta área; no se puede reactivar el registro duplicado."
            });
        }
        const [result] = await db.execute(
            `UPDATE servicios_catalogo
             SET activo = 1, fecha_eliminacion = NULL
             WHERE id = ? AND activo = 0`, [id]
        );
        if (!result.affectedRows) {
            return res.status(409).json({ ok: false, mensaje: "El servicio cambió de estado. Actualiza la lista e inténtalo de nuevo." });
        }
        return res.json({ ok: true, mensaje: "Servicio reactivado." });
    } catch (error) {
        console.error("Error al reactivar servicio:", error);
        return res.status(500).json({ ok: false, mensaje: "No fue posible reactivar el servicio." });
    }
});


/* =========================================================
   REPORTES GENERALES DE COMPROMISOS
   ========================================================= */

app.get("/api/reportes/compromisos/opciones", async (req, res) => {
    try {
        const usuario = await obtenerUsuarioSolicitante(req);
        if (!usuario) {
            return res.status(401).json({ ok: false, mensaje: "No fue posible identificar al usuario." });
        }
        if (!["administrador", "lider"].includes(usuario.rol)) {
            return respuestaSinPermiso(res);
        }

        const esLider = usuario.rol === "lider";
        const [departamentosRows] = esLider
            ? [[{ departamento: usuario.departamento }]]
            : await db.execute(`SELECT DISTINCT departamento FROM usuarios WHERE activo = 1 AND departamento IS NOT NULL AND TRIM(departamento) <> '' ORDER BY departamento`);

        let departamento = esLider
            ? String(usuario.departamento || "").trim()
            : String(req.query.departamento || "").trim();
        if (!esLider && departamento === "todos") departamento = "";
        let area = String(req.query.area || "").trim();
        if (area === "todas") area = "";
        const condicionesColaboradores = ["activo = 1"];
        const parametrosColaboradores = [];
        if (departamento) {
            condicionesColaboradores.push("TRIM(departamento) = TRIM(?)");
            parametrosColaboradores.push(departamento);
        }
        if (area) {
            condicionesColaboradores.push("TRIM(area) = TRIM(?)");
            parametrosColaboradores.push(area);
        }
        const [areas] = await db.execute(
            `SELECT DISTINCT area FROM usuarios
             WHERE activo = 1 AND area IS NOT NULL AND TRIM(area) <> ''
             ${departamento ? "AND TRIM(departamento) = TRIM(?)" : ""}
             ORDER BY area`,
            departamento ? [departamento] : []
        );
        const [colaboradores] = await db.execute(
            `SELECT id, nombre FROM usuarios
             WHERE ${condicionesColaboradores.join(" AND ")}
             ORDER BY nombre`,
            parametrosColaboradores
        );

        return res.json({
            ok: true,
            departamentoFijo: esLider ? departamento : null,
            departamentos: departamentosRows.map((fila) => fila.departamento).filter(Boolean),
            areas: areas.map((fila) => fila.area).filter(Boolean),
            colaboradores: colaboradores.map(({ id, nombre }) => ({ id, nombre }))
        });
    } catch (error) {
        console.error("ERROR CARGANDO FILTROS DE REPORTES:", error);
        return res.status(500).json({ ok: false, mensaje: "No fue posible cargar los filtros del reporte." });
    }
});

app.get("/api/reportes/compromisos", async (req, res) => {
    try {
        const usuario = await obtenerUsuarioSolicitante(req);
        if (!usuario) {
            return res.status(401).json({ ok: false, mensaje: "No fue posible identificar al usuario." });
        }
        if (!["administrador", "lider"].includes(usuario.rol)) {
            return respuestaSinPermiso(res);
        }

        const desde = String(req.query.desde || "").trim();
        const hasta = String(req.query.hasta || "").trim();
        const estados = String(req.query.estados || req.query.estado || "todos")
            .split(",")
            .map((valor) => valor.trim())
            .filter(Boolean);
        const departamentoSolicitado = String(req.query.departamento || "").trim();
        const areaSolicitada = String(req.query.area || "").trim();
        const colaboradorId = String(req.query.colaborador || "").trim();
        if ((desde && !fechaISOValida(desde)) || (hasta && !fechaISOValida(hasta)) || (desde && hasta && desde > hasta)) {
            return res.status(400).json({ ok: false, mensaje: "El rango de fechas no es válido." });
        }
        if (colaboradorId && colaboradorId !== "todos" && (!/^\d+$/.test(colaboradorId) || Number(colaboradorId) < 1)) {
            return res.status(400).json({ ok: false, mensaje: "El colaborador seleccionado no es válido." });
        }
        const estadosPermitidos = ["todos", ...ESTADOS_COMPROMISO];
        if (!estados.length || estados.some((estado) => !estadosPermitidos.includes(estado))) {
            return res.status(400).json({ ok: false, mensaje: "El estatus seleccionado no es válido." });
        }

        const condiciones = ["(r.ReunionId IS NULL OR r.Estado <> 'Cancelada')", "u.activo = 1"];
        const parametros = [];
        const departamento = usuario.rol === "lider"
            ? String(usuario.departamento || "").trim()
            : departamentoSolicitado === "todos" ? "" : departamentoSolicitado;
        const area = areaSolicitada === "todas" ? "" : areaSolicitada;
        if (usuario.rol === "lider") {
            condiciones.push("TRIM(u.departamento) = TRIM(?)");
            parametros.push(departamento);
        } else if (departamento) {
            condiciones.push("TRIM(u.departamento) = TRIM(?)");
            parametros.push(departamento);
        }
        if (area) {
            condiciones.push("TRIM(u.area) = TRIM(?)");
            parametros.push(area);
        }
        if (colaboradorId && colaboradorId !== "todos") {
            condiciones.push("u.id = ?");
            parametros.push(Number(colaboradorId));
        }
        if (desde) {
            condiciones.push("DATE(c.FechaFinEstimada) >= ?");
            parametros.push(desde);
        }
        if (hasta) {
            condiciones.push("DATE(c.FechaFinEstimada) <= ?");
            parametros.push(hasta);
        }
        if (!estados.includes("todos")) {
            condiciones.push(`(${SQL_ESTADO_COMPROMISO}) IN (${estados.map(() => "?").join(", ")})`);
            parametros.push(...estados);
        }

        const [filas] = await db.execute(
            `SELECT c.CompromisoId AS id, c.Titulo AS titulo, c.Descripcion AS descripcion,
                    c.Prioridad AS prioridad, c.FechaInicioEstimada AS fechaInicio,
                    c.FechaFinEstimada AS fechaLimite, c.FechaFinReal AS fechaCompletado,
                    c.FechaAprobacion AS fechaAprobacion,
                    ${SQL_ESTADO_COMPROMISO} AS estadoClave, c.Aprobado AS aprobado,
                    u.nombre AS colaborador, u.departamento AS departamento, u.area AS area,
                    r.Titulo AS reunion
             FROM compromisos c
             LEFT JOIN reuniones r ON r.ReunionId = c.ReunionId
             INNER JOIN usuarios u ON u.id = c.UsuarioAsignadoId
             WHERE ${condiciones.join(" AND ")}
             ORDER BY u.departamento, u.nombre, c.FechaFinEstimada, c.CompromisoId`,
            parametros
        );
        const etiquetas = {
            pendiente: "Pendiente",
            vencido: "Vencido",
            "en-revision": "En espera de visto bueno",
            completado: "Completado",
            "completado-destiempo": "Completado a destiempo"
        };
        return res.json({
            ok: true,
            departamento: departamento || "Todos los departamentos",
            area: area || "Todas las áreas",
            compromisos: filas.map((fila) => ({
                ...fila,
                descripcion: fila.descripcion || fila.titulo,
                estado: etiquetas[fila.estadoClave] || "Pendiente"
            }))
        });
    } catch (error) {
        console.error("ERROR GENERANDO REPORTE DE COMPROMISOS:", error);
        return res.status(500).json({ ok: false, mensaje: "No fue posible generar el reporte de compromisos." });
    }
});

app.get("/api/reportes/innovaciones", async (req, res) => {
    try {
        const usuario = await obtenerUsuarioSolicitante(req);
        if (!usuario) {
            return res.status(401).json({ ok: false, mensaje: "No fue posible identificar al usuario." });
        }
        if (!["administrador", "lider"].includes(usuario.rol)) {
            return respuestaSinPermiso(res);
        }

        const desde = String(req.query.desde || "").trim();
        const hasta = String(req.query.hasta || "").trim();
        const estados = String(req.query.estados || "todos").split(",").map((valor) => valor.trim()).filter(Boolean);
        const departamentoSolicitado = String(req.query.departamento || "").trim();
        const areaSolicitada = String(req.query.area || "").trim();
        const colaboradorId = String(req.query.colaborador || "").trim();
        if ((desde && !fechaISOValida(desde)) || (hasta && !fechaISOValida(hasta)) || (desde && hasta && desde > hasta)) {
            return res.status(400).json({ ok: false, mensaje: "El rango de fechas no es válido." });
        }
        if (colaboradorId && colaboradorId !== "todos" && (!/^\d+$/.test(colaboradorId) || Number(colaboradorId) < 1)) {
            return res.status(400).json({ ok: false, mensaje: "El colaborador seleccionado no es válido." });
        }
        const estadosPermitidos = ["todos", "completadas", "pendientes-autorizar"];
        if (!estados.length || estados.some((estado) => !estadosPermitidos.includes(estado))) {
            return res.status(400).json({ ok: false, mensaje: "El estatus de innovación seleccionado no es válido." });
        }

        const condiciones = [];
        const parametros = [];
        const departamento = usuario.rol === "lider"
            ? String(usuario.departamento || "").trim()
            : departamentoSolicitado === "todos" ? "" : departamentoSolicitado;
        const area = areaSolicitada === "todas" ? "" : areaSolicitada;
        if (usuario.rol === "lider") {
            condiciones.push("TRIM(u.departamento) = TRIM(?)");
            parametros.push(departamento);
        } else if (departamento) {
            condiciones.push("TRIM(u.departamento) = TRIM(?)");
            parametros.push(departamento);
        }
        if (area) {
            condiciones.push("TRIM(COALESCE(NULLIF(i.area_nombre, ''), u.area)) = TRIM(?)");
            parametros.push(area);
        }
        if (colaboradorId && colaboradorId !== "todos") {
            condiciones.push("i.usuario_id = ?");
            parametros.push(Number(colaboradorId));
        }
        if (desde) {
            condiciones.push("DATE(i.fecha_creacion) >= ?");
            parametros.push(desde);
        }
        if (hasta) {
            condiciones.push("DATE(i.fecha_creacion) <= ?");
            parametros.push(hasta);
        }
        if (!estados.includes("todos")) {
            const filtrosEstatus = {
                completadas: "COALESCE(i.aprobada, 0) = 1",
                "pendientes-autorizar": "COALESCE(i.aprobada, 0) = 0"
            };
            condiciones.push(`(${estados.map((estado) => filtrosEstatus[estado]).join(" OR ")})`);
        }

        const [filas] = await db.execute(
            `SELECT i.id, i.nombre_innovacion AS nombreInnovacion,
                    i.actividad_impacta AS actividadImpacta,
                    i.servicio_relacionado AS servicioRelacionado,
                    i.fecha_creacion AS fechaCreacion, i.aprobada AS aprobada,
                    COALESCE(NULLIF(TRIM(CONCAT_WS(' ', i.responsable_nombre, i.responsable_apellido)), ''), u.nombre, 'Sin colaborador') AS colaborador,
                    COALESCE(NULLIF(TRIM(u.departamento), ''), 'Sin departamento') AS departamento,
                    COALESCE(NULLIF(TRIM(i.area_nombre), ''), NULLIF(TRIM(u.area), ''), 'Sin área') AS area
             FROM innovaciones i
             LEFT JOIN usuarios u ON u.id = i.usuario_id
             ${condiciones.length ? `WHERE ${condiciones.join(" AND ")}` : ""}
             ORDER BY i.fecha_creacion DESC, i.id DESC`,
            parametros
        );
        return res.json({
            ok: true,
            departamento: departamento || "Todos los departamentos",
            area: area || "Todas las áreas",
            innovaciones: filas.map((fila) => ({
                ...fila,
                estado: Number(fila.aprobada) === 1 ? "Completada" : "Pendiente de Autorizar"
            }))
        });
    } catch (error) {
        console.error("ERROR GENERANDO REPORTE DE INNOVACIONES:", error);
        return res.status(500).json({ ok: false, mensaje: "No fue posible generar el reporte de innovaciones." });
    }
});


/* =========================================================
   OBTENER TODOS LOS COMPROMISOS
   ========================================================= */

/*
 * Status 2 ("en progreso") ya no existe como estatus: los
 * compromisos que lo tengan cuentan como pendientes (ver
 * js/server/sql/compromisos_estatus_nuevos.sql).
 */
const STATUS_A_ESTADO = {

    1: "pendiente",
    2: "pendiente"

};


/*
 * Los 5 estatus de un compromiso, calculados (alias `c` de la
 * tabla compromisos):
 *
 * - pendiente: no completado y dentro de su fecha límite.
 * - vencido: no completado y la fecha límite ya pasó.
 * - en-revision: el responsable lo marcó como completado
 *   (Status 3) y falta el visto bueno del líder (Aprobado), el
 *   mismo patrón que 95%/100% en innovaciones.
 * - completado: con visto bueno, y el responsable lo marcó
 *   (FechaFinReal) a más tardar en su fecha límite.
 * - completado-destiempo: con visto bueno, pero el responsable
 *   lo marcó después de la fecha límite.
 */
const SQL_ESTADO_COMPROMISO = `
    CASE
        WHEN c.Status = 3
            AND COALESCE(c.Aprobado, 0) = 1
            AND c.FechaFinEstimada IS NOT NULL
            AND c.FechaFinReal IS NOT NULL
            AND DATE(c.FechaFinReal) > DATE(c.FechaFinEstimada)
        THEN 'completado-destiempo'
        WHEN c.Status = 3
            AND COALESCE(c.Aprobado, 0) = 1
        THEN 'completado'
        WHEN c.Status = 3
        THEN 'en-revision'
        WHEN c.FechaFinEstimada IS NOT NULL
            AND DATE(c.FechaFinEstimada) < CURDATE()
        THEN 'vencido'
        ELSE 'pendiente'
    END
`;


const ESTADOS_COMPROMISO =
    [
        "pendiente",
        "vencido",
        "en-revision",
        "completado",
        "completado-destiempo"
    ];


app.get(
    "/api/compromisos",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!usuarioSolicitante) {

                return res
                    .status(401)
                    .json({

                        ok: false,

                        mensaje:
                            "No fue posible identificar al usuario."

                    });

            }


            /*
             * administrador ve todo. lider ve los compromisos
             * donde al menos un responsable es de su mismo
             * departamento.
             * operador ve aquellos en los que es responsable.
             * (El responsable principal cuenta aunque no tenga
             * fila en compromiso_responsables.)
             */

            let filtroRol =
                "";

            const parametrosFiltro =
                [];

            if (usuarioSolicitante.rol === "lider") {

                filtroRol = `
                    AND (
                        TRIM(u.departamento) = TRIM(?)
                        OR EXISTS (
                            SELECT 1
                            FROM compromiso_responsables crFiltro
                            INNER JOIN usuarios uFiltro
                                ON uFiltro.id = crFiltro.UsuarioId
                            WHERE
                                crFiltro.CompromisoId = c.CompromisoId
                                AND TRIM(uFiltro.departamento) = TRIM(?)
                        )
                    )
                `;

                parametrosFiltro.push(
                    usuarioSolicitante.departamento || "",
                    usuarioSolicitante.departamento || ""
                );

            }
            else if (usuarioSolicitante.rol === "operador") {

                filtroRol = `
                    AND (
                        c.UsuarioAsignadoId = ?
                        OR EXISTS (
                            SELECT 1
                            FROM compromiso_responsables crFiltro
                            WHERE
                                crFiltro.CompromisoId = c.CompromisoId
                                AND crFiltro.UsuarioId = ?
                        )
                    )
                `;

                parametrosFiltro.push(
                    usuarioSolicitante.id,
                    usuarioSolicitante.id
                );

            }


            const [rows] =
                await db.execute(
                    `
                    SELECT
                        c.CompromisoId,
                        c.Titulo,
                        c.Descripcion,
                        c.PersonasInvolucradas,
                        c.Prioridad,
                        c.FechaInicioEstimada,
                        c.FechaFinEstimada,
                        c.FechaFinOriginal,
                        c.Reagendas,
                        c.FechaFinReal,
                        c.Status,
                        c.Aprobado,
                        c.FechaAprobacion,
                        c.ReunionId,
                        c.OrigenReunionId,
                        c.OrigenObjetivoId,
                        rOrigen.Titulo AS OrigenReunionTitulo,
                        r.Titulo AS ReunionTitulo,
                        r.FechaInicio AS ReunionFecha,
                        u.id AS UsuarioAsignadoId,
                        u.nombre AS ResponsableNombre,
                        ${SQL_ESTADO_COMPROMISO} AS Estado
                    FROM compromisos c
                    LEFT JOIN reuniones r
                        ON r.ReunionId = c.ReunionId
                    LEFT JOIN reuniones rOrigen
                        ON rOrigen.ReunionId = c.OrigenReunionId
                    INNER JOIN usuarios u
                        ON u.id = c.UsuarioAsignadoId
                    WHERE
                        (r.ReunionId IS NULL OR r.Estado <> 'Cancelada')
                        ${filtroRol}
                    ORDER BY
                        c.FechaInicioEstimada DESC,
                        c.CompromisoId DESC
                    `,
                    parametrosFiltro
                );


            const responsablesPorCompromiso =
                await cargarResponsablesDeCompromisos(
                    db,
                    rows.map((row) => row.CompromisoId)
                );


            const compromisos =
                rows.map(
                    row => ({

                        id:
                            row.CompromisoId,

                        descripcion:
                            row.Descripcion ||
                            row.Titulo,

                        /*
                         * usuarioAsignadoId/Nombre = responsable
                         * principal, por compatibilidad.
                         */
                        usuarioAsignadoId:
                            row.UsuarioAsignadoId,

                        usuarioAsignadoNombre:
                            row.ResponsableNombre,

                        responsables:
                            responsablesPorCompromiso.get(row.CompromisoId) ||
                            [
                                {
                                    id: row.UsuarioAsignadoId,
                                    nombre: row.ResponsableNombre
                                }
                            ],

                        personasInvolucradas:
                            parsearPersonasInvolucradas(
                                row.PersonasInvolucradas
                            ),

                        fechaInicio:
                            row.FechaInicioEstimada,

                        fechaLimite:
                            row.FechaFinEstimada,

                        /*
                         * Solo si se re-agendó: la primera fecha
                         * límite y el historial (ver
                         * POST /api/compromisos/:id/reagendar).
                         */
                        fechaLimiteOriginal:
                            row.FechaFinOriginal,

                        reagendas:
                            parsearReagendas(
                                row.Reagendas
                            ),

                        fechaCompletado:
                            row.FechaFinReal,

                        estado:
                            row.Estado,

                        aprobado:
                            Boolean(row.Aprobado),

                        fechaAprobacion:
                            row.FechaAprobacion,

                        prioridad:
                            row.Prioridad,

                        reunionId:
                            row.ReunionId,

                        reunionTitulo:
                            row.ReunionTitulo,

                        reunionFecha:
                            row.ReunionFecha,

                        /* actividad de la que se creó (módulo de Actividades) */
                        origenReunionId:
                            row.OrigenReunionId,

                        origenObjetivoId:
                            row.OrigenObjetivoId,

                        origenReunionTitulo:
                            row.OrigenReunionTitulo

                    })
                );


            return res.json({

                ok: true,

                compromisos:
                    compromisos

            });

        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER COMPROMISOS:",
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        mensajeFaltaMigracionCompromisos(error) ||
                        "No fue posible obtener los compromisos.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   CREAR COMPROMISO DESDE EL MÓDULO (SIN REUNIÓN)
   ========================================================= */

/*
 * Solo administrador y líder, y ambos solo pueden asignar a
 * usuarios de su mismo departamento (mismo criterio con el que el
 * líder ve los compromisos). El compromiso no pertenece a
 * ninguna reunión (ReunionId NULL), así que las resincronizaciones
 * de compromisos de reuniones nunca lo tocan.
 */

function fechaISOValida(valor) {

    if (typeof valor !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) {
        return false;
    }

    const fecha =
        new Date(`${valor}T00:00:00Z`);

    return (
        !Number.isNaN(fecha.getTime()) &&
        fecha.toISOString().slice(0, 10) === valor
    );

}


app.post(
    "/api/compromisos",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            /*
             * administrador, líder y operador pueden crear
             * compromisos; en los tres casos los responsables
             * deben ser de su mismo departamento y área (se
             * valida más abajo).
             */
            if (
                !usuarioSolicitante ||
                !["administrador", "lider", "operador"].includes(usuarioSolicitante.rol)
            ) {

                return respuestaSinPermiso(res);

            }


            const descripcion =
                String(req.body.descripcion || "").trim();

            /*
             * responsablesIds: [id, ...] (uno o varios). Se sigue
             * aceptando usuarioAsignadoId por si llega de una
             * versión anterior del frontend.
             */
            const responsablesIds =
                [
                    ...new Set(
                        (
                            Array.isArray(req.body.responsablesIds)
                                ? req.body.responsablesIds
                                : [req.body.usuarioAsignadoId]
                        )
                            .map(Number)
                            .filter((id) => id > 0)
                    )
                ];

            /* opcional: usuarios de cualquier departamento */
            const personasInvolucradasIds =
                [
                    ...new Set(
                        (
                            Array.isArray(req.body.personasInvolucradasIds)
                                ? req.body.personasInvolucradasIds
                                : []
                        )
                            .map(Number)
                            .filter((id) => id > 0)
                    )
                ];

            const prioridad =
                req.body.prioridad || "media";

            const hoy = (() => {

                const ahora = new Date();

                return [
                    ahora.getFullYear(),
                    String(ahora.getMonth() + 1).padStart(2, "0"),
                    String(ahora.getDate()).padStart(2, "0")
                ].join("-");

            })();

            const fechaInicio =
                req.body.fechaInicio || hoy;

            const fechaLimite =
                req.body.fechaLimite;

            /*
             * Opcional: el punto de desarrollo (de un objetivo de
             * una reunión) del que se crea el compromiso, desde el
             * módulo de Actividades. Un punto solo se convierte una
             * vez.
             */
            const origenReunionId =
                Number(req.body.origenReunionId) || null;

            const origenObjetivoId =
                origenReunionId && req.body.origenObjetivoId
                    ? String(req.body.origenObjetivoId).trim().slice(0, 64)
                    : null;

            const origenPuntoId =
                origenReunionId && req.body.origenPuntoId
                    ? String(req.body.origenPuntoId).trim().slice(0, 64)
                    : null;


            const error =
                origenReunionId && (!origenObjetivoId || !origenPuntoId)
                    ? "Falta el punto de desarrollo de origen."
                    : !descripcion
                    ? "La descripción es obligatoria."
                    : descripcion.length > 2000
                        ? "La descripción es demasiado larga (máx. 2000 caracteres)."
                        : responsablesIds.length === 0
                            ? "Selecciona al menos un responsable."
                            : responsablesIds.length > MAX_RESPONSABLES_COMPROMISO
                                ? `Máximo ${MAX_RESPONSABLES_COMPROMISO} responsables por compromiso.`
                            : personasInvolucradasIds.length > MAX_PERSONAS_INVOLUCRADAS
                                ? `Máximo ${MAX_PERSONAS_INVOLUCRADAS} personas involucradas por compromiso.`
                            : !["alta", "media", "baja"].includes(prioridad)
                                ? "Prioridad no válida."
                                : !fechaISOValida(fechaInicio) || !fechaISOValida(fechaLimite)
                                    ? "Las fechas de inicio y límite son obligatorias y deben ser válidas."
                                    : fechaLimite < fechaInicio
                                        ? "La fecha límite no puede ser anterior a la fecha de inicio."
                                        : null;

            if (error) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: error
                    });

            }


            const [responsables] =
                await db.query(
                    `
                    SELECT id, nombre, departamento, area
                    FROM usuarios
                    WHERE id IN (?) AND activo = 1
                    `,
                    [
                        responsablesIds
                    ]
                );

            if (responsables.length !== responsablesIds.length) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: "Alguno de los responsables seleccionados no es válido."
                    });

            }

            /*
             * Todos los responsables deben ser del mismo
             * departamento y área que quien crea el compromiso
             * (también para el administrador).
             */
            if (
                responsables.some(
                    (responsable) =>
                        !mismoDepartamento(
                            responsable.departamento,
                            usuarioSolicitante.departamento
                        ) ||
                        !mismoDepartamento(
                            responsable.area,
                            usuarioSolicitante.area
                        )
                )
            ) {

                return res
                    .status(403)
                    .json({
                        ok: false,
                        mensaje: "Solo puedes asignar compromisos a personas de tu departamento y área."
                    });

            }


            /* los nombres se toman de la base de datos, no del cliente */
            let personasInvolucradas =
                [];

            if (personasInvolucradasIds.length > 0) {

                const [involucrados] =
                    await db.query(
                        `
                        SELECT id, nombre
                        FROM usuarios
                        WHERE id IN (?) AND activo = 1
                        `,
                        [
                            personasInvolucradasIds
                        ]
                    );

                if (involucrados.length !== personasInvolucradasIds.length) {

                    return res
                        .status(400)
                        .json({
                            ok: false,
                            mensaje: "Alguna de las personas involucradas no es válida."
                        });

                }

                personasInvolucradas =
                    personasInvolucradasIds.map(
                        (id) => {

                            const persona =
                                involucrados.find(
                                    (involucrado) => Number(involucrado.id) === id
                                );

                            return {
                                id,
                                nombre: persona.nombre
                            };

                        }
                    );

            }


            if (origenReunionId) {

                const [yaConvertida] =
                    await db.execute(
                        `
                        SELECT CompromisoId
                        FROM compromisos
                        WHERE
                            OrigenObjetivoId = ?
                            AND OrigenPuntoId = ?
                        LIMIT 1
                        `,
                        [
                            origenObjetivoId,
                            origenPuntoId
                        ]
                    );

                if (yaConvertida.length > 0) {

                    return res
                        .status(409)
                        .json({
                            ok: false,
                            mensaje: "Este punto ya se convirtió en compromiso."
                        });

                }

            }


            /* mismo orden en que se eligieron: el primero es el principal */
            const responsablesOrdenados =
                responsablesIds.map(
                    (id) =>
                        responsables.find(
                            (responsable) => Number(responsable.id) === id
                        )
                );


            const connection =
                await db.getConnection();

            let insertado;

            try {

                await connection.beginTransaction();

                insertado =
                    await insertarCompromiso(
                        connection,
                        null,
                        {
                            descripcion,
                            responsables:
                                responsablesOrdenados.map(
                                    (responsable) => ({
                                        id: responsable.id,
                                        nombre: responsable.nombre
                                    })
                                ),
                            personasInvolucradas,
                            prioridad,
                            fechaInicio,
                            fechaLimite,
                            estado: "pendiente",
                            origenReunionId,
                            origenObjetivoId,
                            origenPuntoId
                        }
                    );

                if (insertado) {

                    await connection.commit();

                }
                else {

                    await connection.rollback();

                }

            }
            catch (error) {

                await connection.rollback();

                throw error;

            }
            finally {

                connection.release();

            }

            if (!insertado) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: "No fue posible determinar el departamento o área del responsable."
                    });

            }


            return res.json({
                ok: true,
                mensaje: "Compromiso creado correctamente."
            });

        }
        catch (error) {

            console.error(
                "ERROR AL CREAR COMPROMISO:",
                error
            );

            return res
                .status(500)
                .json({
                    ok: false,
                    mensaje:
                        error.code === "ER_BAD_NULL_ERROR"
                            ? "La base de datos aún no permite compromisos sin reunión. Ejecuta js/server/sql/compromisos_sin_reunion.sql."
                            : mensajeFaltaMigracionCompromisos(error) ||
                                "No fue posible crear el compromiso.",
                    error: error.message
                });

        }

    }
);


/* =========================================================
   ACTUALIZAR ESTADO / FECHA LÍMITE DE UN COMPROMISO
   ========================================================= */

/*
 * Desde la vista global de compromisos solo se pueden editar
 * estos dos campos. El resto (responsable, descripción, fecha
 * de inicio, prioridad) se define al crear el compromiso
 * dentro de la reunión y no se modifica aquí.
 */

app.patch(
    "/api/compromisos/:id",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!usuarioSolicitante) {

                return res
                    .status(401)
                    .json({

                        ok: false,

                        mensaje:
                            "No fue posible identificar al usuario."

                    });

            }


            const compromisoId =
                Number(
                    req.params.id
                );


            if (!compromisoId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de compromiso no válido."

                    });

            }


            /*
             * lider solo puede editar compromisos donde algún
             * responsable sea de su departamento, operador solo aquellos
             * en los que es responsable.
             */

            const compromisoActual =
                await obtenerCompromisoParaPermisos(
                    compromisoId
                );

            if (!compromisoActual) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "Compromiso no encontrado."

                    });

            }

            const puedeEditar =
                usuarioSolicitante.rol === "administrador" ||
                esLiderDeCompromiso(usuarioSolicitante, compromisoActual) ||
                (
                    usuarioSolicitante.rol === "operador" &&
                    esResponsableDeCompromiso(usuarioSolicitante, compromisoActual)
                );

            if (!puedeEditar) {

                return respuestaSinPermiso(res);

            }


            /*
             * Sin `estado` (p. ej. solo se fija la fecha límite)
             * se conserva el estatus actual.
             */
            const estado =
                String(
                    req.body.estado ||
                    (
                        Number(compromisoActual.Status) === 3
                            ? "completado"
                            : "pendiente"
                    )
                ).trim();


            /*
             * La fecha límite solo se puede establecer una vez:
             * si el compromiso ya tiene una, se conserva (ver el
             * COALESCE del UPDATE) aunque llegue otra distinta.
             * Excepción: el líder del compromiso (o
             * administrador) puede ampliarla directamente. Ese
             * ajuste no es una re-agenda: no toca
             * FechaFinOriginal ni el historial de Reagendas.
             */

            const fechaLimite =
                req.body.fechaLimite ||
                null;

            const puedeCambiarFecha =
                usuarioSolicitante.rol === "administrador" ||
                esLiderDeCompromiso(usuarioSolicitante, compromisoActual);


            const fechaInicioActual =
                fechaISOoNull(
                    compromisoActual.FechaInicioEstimada
                );

            const errorFecha =
                fechaLimite &&
                !fechaISOValida(fechaLimite)
                    ? "La fecha límite no es válida."
                    : fechaLimite &&
                        fechaInicioActual &&
                        fechaLimite < fechaInicioActual
                        ? "La fecha límite no puede ser anterior a la fecha de inicio."
                        : null;

            if (errorFecha) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            errorFecha

                    });

            }


            if (
                !ESTADO_A_STATUS[estado]
            ) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "Estado de compromiso no válido."

                    });

            }


            /*
             * "Completado" desde aquí es el reporte del
             * responsable (Status = 3): igual que con las
             * innovaciones, no cuenta como completado de verdad
             * hasta que el líder de su departamento da el visto
             * bueno (POST /api/compromisos/:id/aprobar). Por eso,
             * cualquier cambio de estado que no sea "seguir
             * completado" reinicia Aprobado/FechaFinReal: hay
             * que volver a aprobarlo si se reabre y se vuelve a
             * marcar como completado.
             *
             * FechaFinReal es el momento en que el responsable lo
             * marca: contra ella se decide si quedó "completado"
             * o "completado a destiempo".
             */

            const nuevoStatus =
                ESTADO_A_STATUS[estado];

            const seMantieneCompletado =
                nuevoStatus === 3 &&
                Number(compromisoActual.Status) === 3;

            const seCompleta =
                nuevoStatus === 3 &&
                !seMantieneCompletado;


            /*
             * Solo un responsable del compromiso (cualquiera de
             * ellos: el estado es compartido) o un administrador
             * pueden marcarlo como completado. El líder que no es
             * responsable solo da el visto bueno, una vez que el
             * responsable lo completó.
             */

            const esResponsable =
                esResponsableDeCompromiso(usuarioSolicitante, compromisoActual);


            if (
                seCompleta &&
                !esResponsable &&
                usuarioSolicitante.rol !== "administrador"
            ) {

                return res
                    .status(403)
                    .json({

                        ok: false,

                        mensaje:
                            "Solo un responsable del compromiso puede marcarlo como completado."

                    });

            }


            /*
             * Deshacer el completado (volver a pendiente): lo
             * puede hacer un responsable (o administrador). Si ya
             * tenía visto bueno, ese visto bueno solo lo puede
             * quitar el líder (o administrador), así que un
             * operador primero necesita que el líder lo deshaga
             * (POST /api/compromisos/:id/quitar-visto-bueno).
             */

            const seDescompleta =
                nuevoStatus !== 3 &&
                Number(compromisoActual.Status) === 3;

            if (
                seDescompleta &&
                !esResponsable &&
                usuarioSolicitante.rol !== "administrador"
            ) {

                return res
                    .status(403)
                    .json({

                        ok: false,

                        mensaje:
                            "Solo un responsable del compromiso puede deshacer el completado."

                    });

            }

            if (
                seDescompleta &&
                Boolean(compromisoActual.Aprobado) &&
                usuarioSolicitante.rol !== "administrador" &&
                !esLiderDeCompromiso(usuarioSolicitante, compromisoActual)
            ) {

                return res
                    .status(403)
                    .json({

                        ok: false,

                        mensaje:
                            "Este compromiso ya tiene el visto bueno: solo el líder puede deshacerlo."

                    });

            }


            /*
             * Si quien lo completa es líder (o administrador), no
             * tiene sentido que se dé el visto bueno a sí mismo:
             * queda aprobado de una vez.
             */

            const seApruebaDirecto =
                seCompleta &&
                (
                    usuarioSolicitante.rol === "lider" ||
                    usuarioSolicitante.rol === "administrador"
                );


            const [resultado] =
                await db.execute(
                    `
                    UPDATE compromisos
                    SET
                        Status = ?,
                        FechaFinEstimada = IF(?, COALESCE(?, FechaFinEstimada), COALESCE(FechaFinEstimada, ?)),
                        FechaFinReal = CASE WHEN ? THEN FechaFinReal WHEN ? THEN NOW() ELSE NULL END,
                        Aprobado = CASE WHEN ? THEN Aprobado WHEN ? THEN 1 ELSE 0 END,
                        FechaAprobacion = CASE WHEN ? THEN FechaAprobacion WHEN ? THEN NOW() ELSE NULL END,
                        AprobadoPor = CASE WHEN ? THEN AprobadoPor WHEN ? THEN ? ELSE NULL END,
                        FechaActualizacion = NOW()
                    WHERE CompromisoId = ?
                    `,
                    [
                        nuevoStatus,
                        puedeCambiarFecha,
                        fechaLimite,
                        fechaLimite,
                        seMantieneCompletado,
                        seCompleta,
                        seMantieneCompletado,
                        seApruebaDirecto,
                        seMantieneCompletado,
                        seApruebaDirecto,
                        seMantieneCompletado,
                        seApruebaDirecto,
                        usuarioSolicitante.id,
                        compromisoId
                    ]
                );


            if (
                resultado.affectedRows === 0
            ) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "Compromiso no encontrado."

                    });

            }


            return res.json({

                ok: true,

                mensaje:
                    "Compromiso actualizado correctamente."

            });

        }
        catch (error) {

            console.error(
                "ERROR AL ACTUALIZAR COMPROMISO:",
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        mensajeFaltaMigracionCompromisos(error) ||
                            "No fue posible actualizar el compromiso.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   DAR VISTO BUENO A UN COMPROMISO (SOLO LÍDER / ADMIN)
   ---------------------------------------------------------
   Mismo patrón que POST /api/innovaciones/:id/aprobar: solo el
   líder del departamento de algún responsable (o un administrador) puede
   darlo, y solo aplica si el compromiso está reportado como
   completado (Status = 3) y todavía sin aprobar.
   ========================================================= */

app.post(
    "/api/compromisos/:id/aprobar",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!usuarioSolicitante) {

                return res
                    .status(401)
                    .json({

                        ok: false,

                        mensaje:
                            "No fue posible identificar al usuario."

                    });

            }


            if (
                usuarioSolicitante.rol !== "lider" &&
                usuarioSolicitante.rol !== "administrador"
            ) {

                return respuestaSinPermiso(res);

            }


            const compromisoId =
                Number(
                    req.params.id
                );

            if (!compromisoId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de compromiso no válido."

                    });

            }


            const compromisoActual =
                await obtenerCompromisoParaPermisos(
                    compromisoId
                );

            if (!compromisoActual) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "Compromiso no encontrado."

                    });

            }


            if (
                usuarioSolicitante.rol === "lider" &&
                !esLiderDeCompromiso(usuarioSolicitante, compromisoActual)
            ) {

                return respuestaSinPermiso(res);

            }


            if (Number(compromisoActual.Status) !== 3) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "Este compromiso todavía no fue reportado como completado."

                    });

            }


            if (Boolean(compromisoActual.Aprobado)) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "Este compromiso ya tiene el visto bueno."

                    });

            }


            await db.execute(
                `
                UPDATE compromisos
                SET
                    Aprobado = 1,
                    FechaAprobacion = NOW(),
                    AprobadoPor = ?,
                    FechaFinReal = COALESCE(FechaFinReal, NOW()),
                    FechaActualizacion = NOW()
                WHERE CompromisoId = ?
                `,
                [
                    usuarioSolicitante.id,
                    compromisoId
                ]
            );


            return res.json({

                ok: true,

                mensaje:
                    "Compromiso aprobado correctamente."

            });

        }
        catch (error) {

            console.error(
                "ERROR AL APROBAR EL COMPROMISO:",
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        mensajeFaltaMigracionCompromisos(error) ||
                            "No fue posible aprobar el compromiso.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   QUITAR EL VISTO BUENO (SOLO LÍDER / ADMIN)
   ---------------------------------------------------------
   Por si se dio por error: el compromiso vuelve a "En espera
   de visto bueno" (sigue reportado como completado, con la
   misma FechaFinReal).
   ========================================================= */

app.post(
    "/api/compromisos/:id/quitar-visto-bueno",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (
                !usuarioSolicitante ||
                (
                    usuarioSolicitante.rol !== "lider" &&
                    usuarioSolicitante.rol !== "administrador"
                )
            ) {

                return respuestaSinPermiso(res);

            }


            const compromisoId =
                Number(
                    req.params.id
                );

            if (!compromisoId) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: "ID de compromiso no válido."
                    });

            }


            const compromisoActual =
                await obtenerCompromisoParaPermisos(
                    compromisoId
                );

            if (!compromisoActual) {

                return res
                    .status(404)
                    .json({
                        ok: false,
                        mensaje: "Compromiso no encontrado."
                    });

            }


            if (
                usuarioSolicitante.rol === "lider" &&
                !esLiderDeCompromiso(usuarioSolicitante, compromisoActual)
            ) {

                return respuestaSinPermiso(res);

            }


            if (
                Number(compromisoActual.Status) !== 3 ||
                !Boolean(compromisoActual.Aprobado)
            ) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: "Este compromiso no tiene visto bueno."
                    });

            }


            await db.execute(
                `
                UPDATE compromisos
                SET
                    Aprobado = 0,
                    FechaAprobacion = NULL,
                    AprobadoPor = NULL,
                    FechaActualizacion = NOW()
                WHERE CompromisoId = ?
                `,
                [
                    compromisoId
                ]
            );


            return res.json({
                ok: true,
                mensaje: "Se quitó el visto bueno del compromiso."
            });

        }
        catch (error) {

            console.error(
                "ERROR AL QUITAR EL VISTO BUENO DEL COMPROMISO:",
                error
            );

            return res
                .status(500)
                .json({
                    ok: false,
                    mensaje:
                        mensajeFaltaMigracionCompromisos(error) ||
                            "No fue posible quitar el visto bueno.",
                    error: error.message
                });

        }

    }
);


/* =========================================================
   RE-AGENDAR UN COMPROMISO (SOLO LÍDER / ADMIN)
   ---------------------------------------------------------
   Cambia la fecha límite con un motivo obligatorio. La primera
   fecha límite se conserva en FechaFinOriginal y cada cambio se
   agrega al historial (Reagendas). El estatus (vencido, a
   tiempo / a destiempo) se calcula contra la fecha nueva.

   Solo aplica a compromisos vencidos (no completados y con la
   fecha límite ya pasada). No aplica a compromisos ya
   reportados como completados: primero hay que deshacer el
   completado.
   ========================================================= */

app.post(
    "/api/compromisos/:id/reagendar",
    async (req, res) => {

        let connection;

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (
                !usuarioSolicitante ||
                (
                    usuarioSolicitante.rol !== "lider" &&
                    usuarioSolicitante.rol !== "administrador"
                )
            ) {

                return respuestaSinPermiso(res);

            }


            const compromisoId =
                Number(
                    req.params.id
                );

            const fechaNueva =
                String(req.body.fechaLimite || "").trim();

            const motivo =
                String(req.body.motivo || "").trim();


            const error =
                !compromisoId
                    ? "ID de compromiso no válido."
                    : !fechaISOValida(fechaNueva)
                        ? "La nueva fecha límite no es válida."
                        : !motivo
                            ? "Explica el motivo del re-agendado."
                            : motivo.length > MAX_MOTIVO_REAGENDA
                                ? `El motivo es demasiado largo (máx. ${MAX_MOTIVO_REAGENDA} caracteres).`
                                : null;

            if (error) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: error
                    });

            }


            const compromisoActual =
                await obtenerCompromisoParaPermisos(
                    compromisoId
                );

            if (!compromisoActual) {

                return res
                    .status(404)
                    .json({
                        ok: false,
                        mensaje: "Compromiso no encontrado."
                    });

            }


            if (
                usuarioSolicitante.rol === "lider" &&
                !esLiderDeCompromiso(usuarioSolicitante, compromisoActual)
            ) {

                return respuestaSinPermiso(res);

            }


            const fechaAnterior =
                fechaISOoNull(
                    compromisoActual.FechaFinEstimada
                );

            const fechaInicio =
                fechaISOoNull(
                    compromisoActual.FechaInicioEstimada
                );


            const errorEstado =
                Number(compromisoActual.Status) === 3
                    ? "Este compromiso ya se reportó como completado: deshaz el completado para re-agendarlo."
                    : !fechaAnterior || fechaAnterior >= hoyLocalISO()
                        ? "Solo se pueden re-agendar compromisos vencidos."
                    : fechaNueva === fechaAnterior
                        ? "La nueva fecha límite es igual a la actual."
                        : fechaInicio && fechaNueva < fechaInicio
                            ? "La nueva fecha límite no puede ser anterior a la fecha de inicio."
                            : null;

            if (errorEstado) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: errorEstado
                    });

            }


            connection =
                await db.getConnection();

            await connection.beginTransaction();


            /* bloquea la fila para no perder una re-agenda simultánea */
            const [filas] =
                await connection.execute(
                    `
                    SELECT FechaFinEstimada, FechaFinOriginal, Reagendas
                    FROM compromisos
                    WHERE CompromisoId = ?
                    FOR UPDATE
                    `,
                    [
                        compromisoId
                    ]
                );

            if (filas.length === 0) {

                await connection.rollback();

                return res
                    .status(404)
                    .json({
                        ok: false,
                        mensaje: "Compromiso no encontrado."
                    });

            }


            const reagendas =
                [
                    ...parsearReagendas(
                        filas[0].Reagendas
                    ),
                    {
                        fechaAnterior:
                            fechaISOoNull(filas[0].FechaFinEstimada),
                        fechaNueva,
                        motivo,
                        usuarioId:
                            usuarioSolicitante.id,
                        usuarioNombre:
                            usuarioSolicitante.nombre,
                        fecha:
                            new Date().toISOString()
                    }
                ];


            await connection.execute(
                `
                UPDATE compromisos
                SET
                    FechaFinOriginal = COALESCE(FechaFinOriginal, FechaFinEstimada),
                    FechaFinEstimada = ?,
                    Reagendas = ?,
                    FechaActualizacion = NOW()
                WHERE CompromisoId = ?
                `,
                [
                    fechaNueva,
                    JSON.stringify(reagendas),
                    compromisoId
                ]
            );


            await connection.commit();


            return res.json({
                ok: true,
                mensaje: "Compromiso re-agendado correctamente."
            });

        }
        catch (error) {

            if (connection) {

                await connection.rollback().catch(() => {});

            }

            console.error(
                "ERROR AL RE-AGENDAR EL COMPROMISO:",
                error
            );

            return res
                .status(500)
                .json({
                    ok: false,
                    mensaje:
                        mensajeFaltaMigracionCompromisos(error) ||
                            "No fue posible re-agendar el compromiso.",
                    error: error.message
                });

        }
        finally {

            if (connection) {

                connection.release();

            }

        }

    }
);


/* =========================================================
   ELIMINAR COMPROMISO (VISTA GLOBAL)
   ========================================================= */

app.delete(
    "/api/compromisos/:id",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!usuarioSolicitante) {

                return res
                    .status(401)
                    .json({

                        ok: false,

                        mensaje:
                            "No fue posible identificar al usuario."

                    });

            }


            const compromisoId =
                Number(
                    req.params.id
                );

            if (!compromisoId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de compromiso no válido."

                    });

            }


            /*
             * Mismo criterio que al editar: lider solo puede
             * borrar compromisos donde algún responsable sea de
             * su departamento, operador solo aquellos en los que es
             * responsable.
             */

            const compromisoActual =
                await obtenerCompromisoParaPermisos(
                    compromisoId
                );

            if (!compromisoActual) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "Compromiso no encontrado."

                    });

            }

            const puedeEliminar =
                usuarioSolicitante.rol === "administrador" ||
                esLiderDeCompromiso(usuarioSolicitante, compromisoActual) ||
                (
                    usuarioSolicitante.rol === "operador" &&
                    esResponsableDeCompromiso(usuarioSolicitante, compromisoActual)
                );

            if (!puedeEliminar) {

                return respuestaSinPermiso(res);

            }


            await db.execute(
                `
                DELETE FROM compromisos
                WHERE CompromisoId = ?
                `,
                [
                    compromisoId
                ]
            );

            return res.json({

                ok: true,

                mensaje:
                    "Compromiso eliminado correctamente."

            });

        }
        catch (error) {

            console.error(
                "ERROR AL ELIMINAR COMPROMISO:",
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        mensajeFaltaMigracionCompromisos(error) ||
                            "No fue posible eliminar el compromiso.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   OBTENER SECCIONES DE UNA REUNIÓN
   ========================================================= */

app.get(
    "/api/reuniones/:id/secciones",
    async (req, res) => {

        try {

            const reunionId =
                Number(
                    req.params.id
                );


            if (!reunionId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de reunión no válido."

                    });

            }


            if (
                !await validarAccesoReunion(
                    req,
                    res,
                    reunionId
                )
            ) {

                return;

            }


            const [rows] =
                await db.execute(
                    `
                    SELECT
                        ReunionSeccionId,
                        ReunionId,
                        Seccion,
                        Contenido,
                        FechaRegistro,
                        FechaActualizacion
                    FROM reunion_secciones
                    WHERE ReunionId = ?
                    ORDER BY Seccion
                    `,
                    [
                        reunionId
                    ]
                );


            const secciones =
                rows.map(
                    row => {

                        let contenido =
                            row.Contenido;


                        if (
                            typeof contenido ===
                            "string"
                        ) {

                            try {

                                contenido =
                                    JSON.parse(
                                        contenido
                                    );

                            }
                            catch (error) {

                                console.error(
                                    "ERROR PARSEANDO CONTENIDO:",
                                    error
                                );

                            }

                        }


                        return {

                            ReunionSeccionId:
                                row.ReunionSeccionId,

                            ReunionId:
                                row.ReunionId,

                            Seccion:
                                row.Seccion,

                            Contenido:
                                contenido

                        };

                    }
                );


            return res.json({

                ok: true,

                secciones:
                    secciones

            });

        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER SECCIONES:",
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible obtener las secciones.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   GUARDAR / ACTUALIZAR SECCIÓN
   ========================================================= */

app.put(
    "/api/reuniones/:id/secciones/:seccion",
    async (req, res) => {

        try {

            const reunionId =
                Number(
                    req.params.id
                );


            const seccion =
                String(
                    req.params.seccion ||
                    ""
                ).trim();


            const contenido =
                req.body.contenido;


            if (!reunionId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de reunión no válido."

                    });

            }


            if (
                !await validarAccesoReunion(
                    req,
                    res,
                    reunionId
                )
            ) {

                return;

            }


            if (!seccion) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "La sección es obligatoria."

                    });

            }


            if (
                contenido ===
                undefined
            ) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "El contenido es obligatorio."

                    });

            }


            if (
                !/^[a-zA-Z0-9_-]{1,50}$/
                    .test(seccion)
            ) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "Nombre de sección no válido."

                    });

            }


            const contenidoJSON =
                JSON.stringify(
                    contenido
                );


            await db.execute(
                `
                INSERT INTO reunion_secciones
                (
                    ReunionId,
                    Seccion,
                    Contenido
                )
                VALUES
                (
                    ?,
                    ?,
                    ?
                )
                ON DUPLICATE KEY UPDATE
                    Contenido = VALUES(Contenido),
                    FechaActualizacion =
                        CURRENT_TIMESTAMP
                `,
                [
                    reunionId,
                    seccion,
                    contenidoJSON
                ]
            );


            /*
             * Deja rastro en la reunión de que algo se
             * modificó (relevante sobre todo para reuniones
             * ya finalizadas que siguen editables ese día).
             */

            await db.execute(
                `
                UPDATE reuniones
                SET FechaActualizacion = NOW()
                WHERE ReunionId = ?
                `,
                [
                    reunionId
                ]
            );


            return res.json({

                ok: true,

                mensaje:
                    "Sección guardada correctamente."

            });

        }
        catch (error) {

            console.error(
                "ERROR AL GUARDAR SECCIÓN:",
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible guardar la sección.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   OBTENER HISTORIAL DE REUNIONES
   ========================================================= */

app.get(
    "/api/reuniones/historial",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!usuarioSolicitante) {

                return res
                    .status(401)
                    .json({

                        ok: false,

                        mensaje:
                            "No fue posible identificar al usuario."

                    });

            }


            const alcance =
                filtroAlcanceReuniones(
                    usuarioSolicitante
                );


            const [
                reuniones
            ] =
                await db.execute(
                    `
                    SELECT
                        r.ReunionId,
                        r.Titulo,
                        r.Descripcion,
                        r.FechaInicio,
                        r.FechaFin,
                        r.Lugar,
                        r.Estado,
                        r.UsuarioCreadorId,
                        r.FechaRegistro,
                        r.FechaActualizacion,

                        r.DepartamentoId,
                        s.SubsidiaryName AS Departamento,

                        r.AreaId,
                        a.AreaName AS Area,

                        u.nombre AS CreadorNombre,

                        COUNT(
                            DISTINCT rp.ReunionParticipanteId
                        ) AS TotalParticipantes,

                        COALESCE(
                            JSON_LENGTH(
                                (
                                    SELECT
                                        rs.Contenido
                                    FROM reunion_secciones rs
                                    WHERE
                                        rs.ReunionId =
                                            r.ReunionId
                                        AND rs.Seccion =
                                            'objetivos'
                                    LIMIT 1
                                )
                            ),
                            0
                        ) AS TotalObjetivos,

                        COALESCE(
                            JSON_LENGTH(
                                (
                                    SELECT
                                        rs.Contenido
                                    FROM reunion_secciones rs
                                    WHERE
                                        rs.ReunionId =
                                            r.ReunionId
                                        AND rs.Seccion =
                                            'compromisos'
                                    LIMIT 1
                                )
                            ),
                            0
                        ) AS TotalCompromisos

                    FROM reuniones r

                    LEFT JOIN reunion_participantes rp
                        ON rp.ReunionId =
                           r.ReunionId

                    LEFT JOIN subsidiaries s
                        ON s.SubsidiaryId =
                           r.DepartamentoId

                    LEFT JOIN areas a
                        ON a.AreaId =
                           r.AreaId

                    LEFT JOIN usuarios u
                        ON u.id =
                           r.UsuarioCreadorId

                    WHERE
                        r.Estado IN (
                            'Finalizada',
                            'Cancelada'
                        )

                        ${alcance.sql}

                    GROUP BY
                        r.ReunionId,
                        r.Titulo,
                        r.Descripcion,
                        r.FechaInicio,
                        r.FechaFin,
                        r.Lugar,
                        r.Estado,
                        r.UsuarioCreadorId,
                        r.FechaRegistro,
                        r.FechaActualizacion,
                        r.DepartamentoId,
                        s.SubsidiaryName,
                        r.AreaId,
                        a.AreaName,
                        u.nombre

                    ORDER BY
                        r.FechaInicio DESC
                    `,
                    alcance.parametros
                );


            await adjuntarParticipantesAReuniones(
                reuniones
            );


            return res.json({

                ok: true,

                reuniones:
                    reuniones

            });

        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER HISTORIAL:",
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible obtener el historial de reuniones.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   OBTENER REUNIÓN POR ID
   ========================================================= */

app.get(
    "/api/reuniones/:id",
    async (req, res) => {

        try {

            const reunionId =
                Number(
                    req.params.id
                );


            if (!reunionId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de reunión no válido."

                    });

            }


            if (
                !await validarAccesoReunion(
                    req,
                    res,
                    reunionId
                )
            ) {

                return;

            }


            /* =================================================
               REUNIÓN + CREADOR + DEPARTAMENTO + ÁREA
               ================================================= */

            const [
                reuniones
            ] =
                await db.execute(
                    `
                    SELECT

                        r.ReunionId,
                        r.Titulo,
                        r.Descripcion,
                        r.FechaInicio,
                        r.FechaFin,
                        r.Lugar,
                        r.Estado,
                        r.FechaFinalizacion,
                        r.FechaRegistro,
                        r.FechaActualizacion,
                        r.UsuarioCreadorId,

                        u.nombre AS CreadorNombre,

                        r.DepartamentoId,
                        s.SubsidiaryName AS Departamento,

                        r.AreaId,
                        a.AreaName AS Area

                    FROM reuniones r

                    LEFT JOIN usuarios u
                        ON u.id =
                           r.UsuarioCreadorId

                    LEFT JOIN subsidiaries s
                        ON s.SubsidiaryId =
                           r.DepartamentoId

                    LEFT JOIN areas a
                        ON a.AreaId =
                           r.AreaId

                    WHERE
                        r.ReunionId = ?

                    LIMIT 1
                    `,
                    [
                        reunionId
                    ]
                );


            if (
                reuniones.length === 0
            ) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "Reunión no encontrada."

                    });

            }


            /* =================================================
               PARTICIPANTES
               ================================================= */

            const [
                participantes
            ] =
                await db.execute(
                    `
                    SELECT
                        rp.UsuarioId,
                        rp.Asistio,
                        rp.Rol,
                        u.nombre,
                        u.correo_electronico,
                        (u.foto_contenido IS NOT NULL) AS tieneFoto

                    FROM reunion_participantes rp

                    INNER JOIN usuarios u
                        ON u.id =
                           rp.UsuarioId

                    WHERE
                        rp.ReunionId = ?

                    ORDER BY
                        u.nombre
                    `,
                    [
                        reunionId
                    ]
                );


            return res.json({

                ok: true,

                reunion:
                    reuniones[0],

                participantes:
                    participantes

            });

        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER REUNIÓN:",
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible obtener la reunión.",

                    error:
                        error.message

                });

        }

    }
);

/* =========================================================
   MIGRAR COMPROMISOS A LA TABLA COMPROMISOS
   ========================================================= */

/*
 * Se ejecuta al finalizar una reunión. Los compromisos viven,
 * mientras la reunión está activa, como JSON dentro de
 * reunion_secciones (Seccion='compromisos'). Al terminar, se
 * archivan como filas reales en la tabla `compromisos`.
 *
 * "Vencido" NO es un valor guardado en Status: se calcula al
 * consultar (ver GET /api/compromisos), comparando la fecha
 * límite contra la fecha actual.
 */

const ESTADO_A_STATUS = {

    "pendiente": 1,
    "completado": 3

};


async function resolverDepartamentoArea(
    connection,
    usuarioAsignadoId
) {

    const [rows] =
        await connection.execute(
            `
            SELECT
                s.SubsidiaryId,
                a.AreaId
            FROM usuarios u
            LEFT JOIN subsidiaries s
                ON s.SubsidiaryName = u.departamento
            LEFT JOIN areas a
                ON a.AreaName = u.area
                AND a.SubsidiaryId = s.SubsidiaryId
            WHERE u.id = ?
            LIMIT 1
            `,
            [
                usuarioAsignadoId
            ]
        );


    if (
        rows.length === 0 ||
        !rows[0].SubsidiaryId ||
        !rows[0].AreaId
    ) {

        return null;

    }


    return {

        departamentoId:
            rows[0].SubsidiaryId,

        areaId:
            rows[0].AreaId

    };

}


/* =========================================================
   COMPROMISOS CON VARIOS RESPONSABLES
   ---------------------------------------------------------
   Todos los responsables viven en compromiso_responsables (ver
   js/server/sql/compromisos_varios_responsables.sql). En la tabla
   compromisos, UsuarioAsignadoId sigue siendo el "responsable
   principal" (el primero): de él salen DepartamentoId/AreaId y
   sirve de respaldo para compromisos que no tengan filas en
   compromiso_responsables (p. ej. creados por un backend que aún
   no tenía este cambio).
   ========================================================= */

const MAX_RESPONSABLES_COMPROMISO = 20;

const LARGO_MAX_PERSONAS_INVOLUCRADAS = 1000;

const MAX_PERSONAS_INVOLUCRADAS = 30;


/*
 * Ids de los responsables de un compromiso (JSON de la reunión o
 * cuerpo de la petición), únicos y en orden. Acepta el formato
 * nuevo (responsables: [{ id, nombre }]) y el anterior
 * (usuarioAsignadoId), igual que los objetivos.
 */
function idsResponsablesCompromiso(
    compromiso
) {

    return [
        ...new Set(
            obtenerResponsablesObjetivo(compromiso)
                .map((responsable) => Number(responsable.id))
                .filter((id) => id > 0)
        )
    ];

}


/*
 * Personas involucradas: ahora son usuarios de cualquier
 * departamento ([{ id, nombre }]) y se guardan como JSON en
 * compromisos.PersonasInvolucradas (TEXT). Los compromisos
 * anteriores tienen texto libre ahí: se conserva tal cual.
 */
function normalizarPersonasInvolucradas(
    valor
) {

    if (Array.isArray(valor)) {

        const vistos =
            new Set();

        const personas =
            valor
                .map(
                    (persona) => ({
                        id:
                            Number(persona?.id),
                        nombre:
                            String(persona?.nombre || "").trim().slice(0, 150)
                    })
                )
                .filter(
                    (persona) =>
                        persona.id > 0 &&
                        !vistos.has(persona.id) &&
                        vistos.add(persona.id)
                )
                .slice(0, MAX_PERSONAS_INVOLUCRADAS);

        return personas.length > 0
            ? JSON.stringify(personas)
            : null;

    }

    return (
        String(valor || "")
            .trim()
            .slice(0, LARGO_MAX_PERSONAS_INVOLUCRADAS) ||
        null
    );

}


/* Inverso de normalizarPersonasInvolucradas: arreglo o texto libre (formato anterior). */
function parsearPersonasInvolucradas(
    valor
) {

    const texto =
        String(valor || "").trim();

    if (texto.startsWith("[")) {

        try {

            const personas =
                JSON.parse(texto);

            if (Array.isArray(personas)) {

                return personas;

            }

        }
        catch {

            /* no era JSON: texto libre que empieza con "[" */

        }

    }

    return texto;

}


/*
 * Map CompromisoId -> [{ id, nombre }] con el responsable
 * principal primero. Los compromisos sin filas en
 * compromiso_responsables no aparecen: quien llama usa el
 * responsable principal como respaldo.
 */
async function cargarResponsablesDeCompromisos(
    connection,
    compromisoIds
) {

    const porCompromiso =
        new Map();

    if (compromisoIds.length === 0) {

        return porCompromiso;

    }


    const [filas] =
        await connection.query(
            `
            SELECT
                cr.CompromisoId,
                u.id,
                u.nombre
            FROM compromiso_responsables cr
            INNER JOIN usuarios u
                ON u.id = cr.UsuarioId
            INNER JOIN compromisos c
                ON c.CompromisoId = cr.CompromisoId
            WHERE cr.CompromisoId IN (?)
            ORDER BY
                cr.CompromisoId,
                (u.id = c.UsuarioAsignadoId) DESC,
                u.nombre
            `,
            [
                compromisoIds
            ]
        );


    filas.forEach(
        (fila) => {

            if (!porCompromiso.has(fila.CompromisoId)) {

                porCompromiso.set(
                    fila.CompromisoId,
                    []
                );

            }

            porCompromiso
                .get(fila.CompromisoId)
                .push({
                    id: fila.id,
                    nombre: fila.nombre
                });

        }
    );


    return porCompromiso;

}


/*
 * Datos para decidir permisos sobre un compromiso: sus
 * responsables (ids) y los departamentos de todos ellos. El líder
 * de cualquiera de esos departamentos puede gestionarlo, igual que
 * lo ve en GET /api/compromisos.
 */
async function obtenerCompromisoParaPermisos(
    compromisoId
) {

    const [filas] =
        await db.execute(
            `
            SELECT
                c.UsuarioAsignadoId,
                c.Status,
                c.FechaInicioEstimada,
                c.FechaFinEstimada,
                c.FechaFinOriginal,
                c.Reagendas,
                c.FechaFinReal,
                c.Aprobado,
                u.departamento
            FROM compromisos c
            INNER JOIN usuarios u
                ON u.id = c.UsuarioAsignadoId
            WHERE c.CompromisoId = ?
            LIMIT 1
            `,
            [
                compromisoId
            ]
        );

    if (filas.length === 0) {

        return null;

    }


    const [responsables] =
        await db.execute(
            `
            SELECT u.id, u.departamento
            FROM compromiso_responsables cr
            INNER JOIN usuarios u
                ON u.id = cr.UsuarioId
            WHERE cr.CompromisoId = ?
            `,
            [
                compromisoId
            ]
        );


    return {

        ...filas[0],

        responsablesIds:
            new Set([
                Number(filas[0].UsuarioAsignadoId),
                ...responsables.map((responsable) => Number(responsable.id))
            ]),

        departamentos:
            [
                filas[0].departamento,
                ...responsables.map((responsable) => responsable.departamento)
            ]

    };

}


function esResponsableDeCompromiso(
    usuario,
    compromiso
) {

    return compromiso.responsablesIds.has(
        Number(usuario.id)
    );

}


function mismoDepartamento(
    a,
    b
) {

    const departamentoA =
        String(a || "").trim();

    return (
        departamentoA !== "" &&
        departamentoA === String(b || "").trim()
    );

}


function esLiderDeCompromiso(
    usuario,
    compromiso
) {

    return (
        usuario.rol === "lider" &&
        compromiso.departamentos.some(
            (departamento) =>
                mismoDepartamento(
                    departamento,
                    usuario.departamento
                )
        )
    );

}


/*
 * Si la base de datos todavía no tiene el script de varios
 * responsables, las consultas fallan con estos códigos: se
 * explica qué falta en vez de un error genérico.
 */
function mensajeFaltaMigracionCompromisos(
    error
) {

    if (
        error?.code === "ER_BAD_FIELD_ERROR" &&
        /FechaFinOriginal|Reagendas|OrigenReunionId|OrigenObjetivoId|OrigenPuntoId/.test(error.message || "")
    ) {

        return "La base de datos aún no tiene los cambios para re-agendar compromisos. Ejecuta js/server/sql/compromisos_reagendar.sql.";

    }

    return ["ER_NO_SUCH_TABLE", "ER_BAD_FIELD_ERROR"].includes(error?.code)
        ? "La base de datos aún no tiene los cambios de compromisos con varios responsables. Ejecuta js/server/sql/compromisos_varios_responsables.sql."
        : null;

}


/* =========================================================
   RE-AGENDAS DE UN COMPROMISO
   ---------------------------------------------------------
   Historial de cambios de fecha límite que hace el líder (o
   administrador), guardado como JSON en compromisos.Reagendas:
   [{ fechaAnterior, fechaNueva, motivo, usuarioId,
      usuarioNombre, fecha }]. La primera fecha límite queda en
   FechaFinOriginal; FechaFinEstimada siempre es la vigente.
   ========================================================= */

const MAX_MOTIVO_REAGENDA = 1000;


function parsearReagendas(
    valor
) {

    if (Array.isArray(valor)) {

        return valor;

    }

    if (!valor) {

        return [];

    }

    try {

        const lista =
            JSON.parse(valor);

        return Array.isArray(lista)
            ? lista
            : [];

    }
    catch {

        return [];

    }

}


/*
 * Fecha (Date o "YYYY-MM-DD...") a "YYYY-MM-DD" en hora
 * local, o null.
 */
function fechaISOoNull(
    valor
) {

    if (!valor) {

        return null;

    }

    if (
        typeof valor === "string" &&
        /^\d{4}-\d{2}-\d{2}/.test(valor) &&
        valor.length <= 10
    ) {

        return valor.slice(0, 10);

    }

    const fecha =
        new Date(valor);

    if (Number.isNaN(fecha.getTime())) {

        return null;

    }

    return [
        fecha.getFullYear(),
        String(fecha.getMonth() + 1).padStart(2, "0"),
        String(fecha.getDate()).padStart(2, "0")
    ].join("-");

}


/*
 * Al reinsertar un compromiso de reunión (ver
 * insertarCompromiso) puede haber dos historiales de re-agendas:
 * el del JSON de la reunión (re-agendado dentro de la reunión) y
 * el de la fila que ya existía en la tabla (re-agendado desde el
 * módulo). Las re-agendas solo se agregan, nunca se quitan, así
 * que gana el historial más largo; con él se decide la fecha
 * límite vigente y la original.
 */
function combinarReagendas(
    compromiso,
    previo
) {

    const delJSON =
        parsearReagendas(
            compromiso.reagendas
        );

    const dePrevio =
        parsearReagendas(
            previo?.Reagendas
        );

    const reagendas =
        delJSON.length > dePrevio.length
            ? delJSON
            : dePrevio;

    if (reagendas.length === 0) {

        return {
            reagendas: null,
            fechaFinOriginal: null,
            fechaFinEstimada:
                previo?.FechaFinEstimada ||
                compromiso.fechaLimite ||
                null
        };

    }

    return {

        reagendas:
            JSON.stringify(reagendas),

        fechaFinOriginal:
            fechaISOoNull(previo?.FechaFinOriginal) ||
            fechaISOoNull(compromiso.fechaLimiteOriginal) ||
            fechaISOoNull(reagendas[0].fechaAnterior),

        /*
         * La fecha vigente sale de donde vino el historial que
         * ganó, no de la última re-agenda: después de re-agendar,
         * el líder pudo haber ampliado la fecha directamente (eso
         * no se registra en el historial).
         */
        fechaFinEstimada:
            fechaISOoNull(
                reagendas === delJSON
                    ? compromiso.fechaLimite
                    : previo?.FechaFinEstimada
            ) ||
            fechaISOoNull(
                reagendas[reagendas.length - 1].fechaNueva
            )

    };

}


/*
 * `previo` (opcional) es la fila que este compromiso ya tenía
 * en la tabla (ver resincronizarCompromisos): se reinserta con
 * el mismo CompromisoId, para que el compromiso conserve su
 * identidad al pasar de una reunión a la siguiente en vez de
 * duplicarse. También se conservan la fecha límite (solo se
 * puede establecer una vez) y, si mientras tanto se reportó
 * como completado desde el módulo, ese avance y su visto bueno.
 */
async function insertarCompromiso(
    connection,
    reunionId,
    compromiso,
    previo = null
) {

    /*
     * Solo usuarios que existen: un id huérfano (usuario
     * borrado) haría fallar la llave foránea y, con ella, la
     * sincronización de todos los compromisos de la reunión.
     */
    const idsSolicitados =
        idsResponsablesCompromiso(
            compromiso
        );

    const [existentes] =
        idsSolicitados.length > 0
            ? await connection.query(
                `
                SELECT id
                FROM usuarios
                WHERE id IN (?)
                `,
                [
                    idsSolicitados
                ]
            )
            : [[]];

    const idsExistentes =
        new Set(
            existentes.map((usuario) => Number(usuario.id))
        );

    const responsablesIds =
        idsSolicitados.filter(
            (id) => idsExistentes.has(id)
        );

    const usuarioAsignadoId =
        responsablesIds[0];


    if (!usuarioAsignadoId) {

        console.warn(
            `Compromiso sin responsables válidos en reunión ${reunionId}, se omite:`,
            compromiso
        );

        return false;

    }


    const deptoArea =
        await resolverDepartamentoArea(
            connection,
            usuarioAsignadoId
        );


    if (!deptoArea) {

        console.warn(
            `No fue posible resolver departamento/área para el usuario ${usuarioAsignadoId} (reunión ${reunionId}), se omite el compromiso.`
        );

        return false;

    }


    const descripcion =
        String(
            compromiso.descripcion ||
            ""
        ).trim();


    const status =
        ESTADO_A_STATUS[compromiso.estado] ||
        1;


    /*
     * Completado dentro de la reunión: FechaFinReal es cuando el
     * responsable lo marcó (fechaCompletado), contra la que se
     * decide si quedó a tiempo o a destiempo. Solo cuenta como
     * aprobado si quien dio el visto bueno (aprobadoPorId, ver
     * commitmentList.js) es de verdad líder o administrador; si
     * no, queda en espera de visto bueno (ver
     * POST /api/compromisos/:id/aprobar).
     */

    const fechaCompletado =
        status === 3 &&
        compromiso.fechaCompletado
            ? new Date(compromiso.fechaCompletado)
            : null;

    const fechaFinReal =
        status === 3
            ? (
                fechaCompletado &&
                !Number.isNaN(fechaCompletado.getTime())
                    ? fechaCompletado
                    : new Date()
            )
            : null;


    let aprobadorId =
        null;

    const fechaAprobacionReunion =
        compromiso.fechaAprobacion
            ? new Date(compromiso.fechaAprobacion)
            : null;

    if (
        status === 3 &&
        compromiso.aprobado === true &&
        Number(compromiso.aprobadoPorId)
    ) {

        const [aprobadores] =
            await connection.execute(
                `
                SELECT id
                FROM usuarios
                WHERE
                    id = ?
                    AND rol IN ('lider', 'administrador')
                LIMIT 1
                `,
                [
                    Number(compromiso.aprobadoPorId)
                ]
            );

        aprobadorId =
            aprobadores.length > 0
                ? aprobadores[0].id
                : null;

    }


    /*
     * Si mientras tanto se completó (o aprobó) desde el módulo,
     * se conserva ese avance en vez de lo que diga la reunión.
     */
    const conservaCompletado =
        Number(previo?.Status) === 3 &&
        (
            Number(previo.Aprobado) === 1 ||
            !aprobadorId
        );


    /*
     * Fecha límite vigente, original e historial de re-agendas
     * (ver combinarReagendas).
     */
    const reagenda =
        combinarReagendas(
            compromiso,
            previo
        );

    const [resultado] = await connection.execute(
        `
        INSERT INTO compromisos
        (
            CompromisoId,
            ReunionId,
            Titulo,
            Descripcion,
            PersonasInvolucradas,
            UsuarioAsignadoId,
            DepartamentoId,
            AreaId,
            Prioridad,
            FechaInicioEstimada,
            FechaFinEstimada,
            FechaFinOriginal,
            Reagendas,
            OrigenReunionId,
            OrigenObjetivoId,
            OrigenPuntoId,
            Status,
            FechaFinReal,
            Aprobado,
            FechaAprobacion,
            AprobadoPor
        )
        VALUES
        (
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        )
        `,
        [
            previo?.CompromisoId || null,
            reunionId,
            descripcion.slice(0, 250) || "Compromiso",
            descripcion || null,
            normalizarPersonasInvolucradas(
                compromiso.personasInvolucradas
            ),
            usuarioAsignadoId,
            deptoArea.departamentoId,
            deptoArea.areaId,
            compromiso.prioridad || "media",
            compromiso.fechaInicio || null,
            reagenda.fechaFinEstimada,
            reagenda.fechaFinOriginal,
            reagenda.reagendas,
            Number(compromiso.origenReunionId) ||
                Number(previo?.OrigenReunionId) ||
                null,
            compromiso.origenObjetivoId
                ? String(compromiso.origenObjetivoId).slice(0, 64)
                : previo?.OrigenObjetivoId || null,
            compromiso.origenPuntoId
                ? String(compromiso.origenPuntoId).slice(0, 64)
                : previo?.OrigenPuntoId || null,
            conservaCompletado
                ? 3
                : status,
            conservaCompletado
                ? previo.FechaFinReal
                : fechaFinReal,
            conservaCompletado
                ? previo.Aprobado
                : (aprobadorId ? 1 : 0),
            conservaCompletado
                ? previo.FechaAprobacion
                : (
                    aprobadorId
                        ? (
                            fechaAprobacionReunion &&
                            !Number.isNaN(fechaAprobacionReunion.getTime())
                                ? fechaAprobacionReunion
                                : new Date()
                        )
                        : null
                ),
            conservaCompletado
                ? previo.AprobadoPor
                : aprobadorId
        ]
    );


    await connection.query(
        `
        INSERT INTO compromiso_responsables
        (
            CompromisoId,
            UsuarioId
        )
        VALUES ?
        `,
        [
            responsablesIds.map(
                (id) => [
                    resultado.insertId,
                    id
                ]
            )
        ]
    );


    return true;

}


/*
 * Inserta un compromiso de reunión en la tabla y, si venía
 * heredado del módulo de compromisos (compromisoModuloId, ver
 * heredar-pendientes), borra la fila original sin reunión: a
 * partir de aquí el compromiso vive como parte de esta reunión
 * y dejarla causaría un duplicado en la vista global. Solo se
 * borra si la inserción funcionó, para no perder el compromiso.
 */
async function insertarCompromisoDeReunion(
    connection,
    reunionId,
    compromiso,
    previo = null
) {

    const compromisoModuloId =
        Number(
            compromiso.compromisoModuloId
        );


    /*
     * Lo que se haya re-agendado desde el módulo mientras la
     * reunión estaba en curso, y la actividad de la que salió,
     * vienen de la fila original (ver combinarReagendas).
     */
    let compromisoAInsertar =
        compromiso;

    if (compromisoModuloId) {

        const [filasModulo] =
            await connection.execute(
                `
                SELECT
                    FechaFinEstimada,
                    FechaFinOriginal,
                    Reagendas,
                    OrigenReunionId,
                    OrigenObjetivoId,
                    OrigenPuntoId
                FROM compromisos
                WHERE
                    CompromisoId = ?
                    AND ReunionId IS NULL
                LIMIT 1
                `,
                [
                    compromisoModuloId
                ]
            );

        if (filasModulo.length > 0) {

            const filaModulo =
                filasModulo[0];

            const reagendasModulo =
                parsearReagendas(
                    filaModulo.Reagendas
                );

            compromisoAInsertar = {

                ...compromiso,

                origenReunionId:
                    compromiso.origenReunionId ||
                    filaModulo.OrigenReunionId,

                origenObjetivoId:
                    compromiso.origenObjetivoId ||
                    filaModulo.OrigenObjetivoId,

                origenPuntoId:
                    compromiso.origenPuntoId ||
                    filaModulo.OrigenPuntoId,

                ...(
                    reagendasModulo.length >
                        parsearReagendas(compromiso.reagendas).length
                        ? {
                            reagendas:
                                reagendasModulo,
                            fechaLimiteOriginal:
                                fechaISOoNull(filaModulo.FechaFinOriginal),
                            fechaLimite:
                                fechaISOoNull(filaModulo.FechaFinEstimada)
                        }
                        : {}
                )

            };

        }

    }


    const insertado =
        await insertarCompromiso(
            connection,
            reunionId,
            compromisoAInsertar,
            previo
        );


    if (
        insertado &&
        compromisoModuloId
    ) {

        await connection.execute(
            `
            DELETE FROM compromisos
            WHERE
                CompromisoId = ?
                AND ReunionId IS NULL
            `,
            [
                compromisoModuloId
            ]
        );

    }

}


/*
 * Refleja el arreglo de compromisos de una reunión en la tabla
 * `compromisos` (se borra y reinserta).
 *
 * Los heredados de una reunión anterior traen compromisoOrigenId
 * (su CompromisoId en la tabla, ver heredar-pendientes): en vez
 * de insertarse como una fila nueva — que dejaba la original de
 * la reunión anterior y duplicaba el compromiso en la vista
 * global, una copia más por cada reunión — se reinsertan con su
 * mismo CompromisoId, ahora como parte de esta reunión.
 *
 * Si la fila original ya no existe es porque se eliminó desde
 * el módulo de compromisos mientras tanto: se respeta y no se
 * vuelve a crear.
 */
async function resincronizarCompromisos(
    connection,
    reunionId,
    compromisos
) {

    const origenIds =
        [
            ...new Set(
                compromisos
                    .map(
                        (compromiso) =>
                            Number(compromiso.compromisoOrigenId)
                    )
                    .filter(Boolean)
            )
        ];


    const [filasPrevias] =
        origenIds.length > 0
            ? await connection.query(
                `
                SELECT
                    CompromisoId,
                    FechaFinEstimada,
                    FechaFinOriginal,
                    Reagendas,
                    OrigenReunionId,
                    OrigenObjetivoId,
                    OrigenPuntoId,
                    Status,
                    FechaFinReal,
                    Aprobado,
                    FechaAprobacion,
                    AprobadoPor
                FROM compromisos
                WHERE
                    CompromisoId IN (?)
                    AND ReunionId IS NOT NULL
                `,
                [
                    origenIds
                ]
            )
            : [[]];


    const previos =
        new Map(
            filasPrevias.map(
                (fila) => [
                    Number(fila.CompromisoId),
                    fila
                ]
            )
        );


    await connection.execute(
        `
        DELETE FROM compromisos
        WHERE ReunionId = ?
        `,
        [
            reunionId
        ]
    );


    /*
     * Las filas heredadas que todavía están en la reunión
     * anterior se borran aquí y se reinsertan abajo, con el
     * mismo CompromisoId, en esta reunión.
     */
    if (previos.size > 0) {

        await connection.query(
            `
            DELETE FROM compromisos
            WHERE CompromisoId IN (?)
            `,
            [
                [...previos.keys()]
            ]
        );

    }


    const origenesUsados =
        new Set();


    for (const compromiso of compromisos) {

        const compromisoOrigenId =
            Number(
                compromiso.compromisoOrigenId
            );


        if (compromisoOrigenId) {

            if (
                !previos.has(compromisoOrigenId) ||
                origenesUsados.has(compromisoOrigenId)
            ) {

                continue;

            }

            origenesUsados.add(
                compromisoOrigenId
            );

        }


        await insertarCompromisoDeReunion(
            connection,
            reunionId,
            compromiso,
            previos.get(compromisoOrigenId) || null
        );

    }

}


async function migrarCompromisosATabla(
    connection,
    reunionId
) {

    const [seccionRows] =
        await connection.execute(
            `
            SELECT Contenido
            FROM reunion_secciones
            WHERE
                ReunionId = ?
                AND Seccion = 'compromisos'
            LIMIT 1
            `,
            [
                reunionId
            ]
        );


    let contenido =
        seccionRows.length > 0
            ? seccionRows[0].Contenido
            : [];


    if (typeof contenido === "string") {

        try {

            contenido =
                JSON.parse(
                    contenido
                );

        }
        catch (error) {

            console.error(
                "ERROR PARSEANDO COMPROMISOS AL FINALIZAR:",
                error
            );

            contenido = [];

        }

    }


    /*
     * Idempotente a propósito: resincronizarCompromisos borra
     * y reinserta, así que si esta función llegara a correr más
     * de una vez para la misma reunión (doble clic en
     * "Terminar", reintento, etc.) no agrega copias extra de
     * los mismos compromisos.
     */

    await resincronizarCompromisos(
        connection,
        reunionId,
        Array.isArray(contenido)
            ? contenido
            : []
    );

}


/* =========================================================
   ACTUALIZAR ESTADO DE REUNIÓN
   ========================================================= */

app.patch(
    "/api/reuniones/:id/estado",
    async (req, res) => {

        let connection;

        try {

            const reunionId =
                Number(
                    req.params.id
                );


            const estado =
                String(
                    req.body.estado ||
                    ""
                ).trim();


            const estadosPermitidos = [

                "Programada",
                "En curso",
                "Finalizada",
                "Cancelada"

            ];


            if (!reunionId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de reunión no válido."

                    });

            }


            if (
                !await validarAccesoReunion(
                    req,
                    res,
                    reunionId
                )
            ) {

                return;

            }


            if (
                !estadosPermitidos.includes(
                    estado
                )
            ) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "Estado de reunión no válido."

                    });

            }


            if (
                estado === "Finalizada"
            ) {

                connection =
                    await db.getConnection();


                await connection.beginTransaction();


                await migrarCompromisosATabla(
                    connection,
                    reunionId
                );


                await connection.execute(
                    `
                    UPDATE reuniones
                    SET
                        Estado = ?,
                        FechaFinalizacion = COALESCE(FechaFinalizacion, NOW()),
                        FechaActualizacion = NOW()
                    WHERE ReunionId = ?
                    `,
                    [
                        estado,
                        reunionId
                    ]
                );


                await connection.commit();

            }
            else {

                await db.execute(
                    `
                    UPDATE reuniones
                    SET
                        Estado = ?,
                        FechaActualizacion = NOW()
                    WHERE ReunionId = ?
                    `,
                    [
                        estado,
                        reunionId
                    ]
                );

            }


            return res.json({

                ok: true,

                mensaje:
                    "Estado de reunión actualizado correctamente."

            });

        }
        catch (error) {

            if (connection) {

                await connection.rollback();

            }


            console.error(
                "ERROR AL ACTUALIZAR ESTADO DE REUNIÓN:",
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible actualizar el estado.",

                    error:
                        error.message

                });

        }
        finally {

            if (connection) {

                connection.release();

            }

        }

    }
);


/* =========================================================
   HEREDAR PENDIENTES A LA SIGUIENTE REUNIÓN
   ========================================================= */

/*
 * Al terminar una reunión, sus objetivos y compromisos que
 * quedaron sin completar (y el desarrollo asociado a esos
 * objetivos) se pueden pasar automáticamente a la siguiente
 * reunión que se inicie. Esto se calcula y se guarda aquí,
 * en el servidor, para que funcione sin importar en qué
 * computadora se programó/finalizó/inició cada reunión (antes
 * dependía de localStorage del navegador, que no se comparte
 * entre compañeros).
 *
 * "PendientesConsumidos" marca la reunión de origen para que
 * sus pendientes no se vuelvan a heredar una segunda vez si
 * se inician varias reuniones seguidas.
 */

function agruparPorPrioridad(
    bloques
) {

    const grupos =
        [];

    let actual = {

        subtitulo:
            null,

        items:
            []

    };


    bloques.forEach(
        (bloque) => {

            if (
                bloque.tipo === "subtitulo"
            ) {

                grupos.push(
                    actual
                );

                actual = {

                    subtitulo:
                        bloque,

                    items:
                        []

                };

            }
            else {

                actual.items.push(
                    bloque
                );

            }

        }
    );

    grupos.push(
        actual
    );


    const esPrioritario =
        (bloque) =>
            bloque.tipo === "punto" &&
            bloque.prioridad;


    return grupos.flatMap(
        (grupo) => {

            const prioritarios =
                grupo.items.filter(
                    esPrioritario
                );

            const normales =
                grupo.items.filter(
                    (bloque) =>
                        !esPrioritario(bloque)
                );

            const itemsOrdenados = [
                ...prioritarios,
                ...normales
            ];

            return grupo.subtitulo
                ? [grupo.subtitulo, ...itemsOrdenados]
                : itemsOrdenados;

        }
    );

}


function contenidoDeSeccion(
    filas,
    seccion,
    fallback
) {

    const fila =
        filas.find(
            (f) =>
                f.Seccion === seccion
        );

    if (!fila) {

        return fallback;

    }


    return typeof fila.Contenido === "string"
        ? JSON.parse(fila.Contenido)
        : fila.Contenido;

}


async function guardarSeccionReunion(
    connection,
    reunionId,
    seccion,
    contenido
) {

    await connection.execute(
        `
        INSERT INTO reunion_secciones
        (
            ReunionId,
            Seccion,
            Contenido
        )
        VALUES
        (
            ?, ?, ?
        )
        ON DUPLICATE KEY UPDATE
            Contenido = VALUES(Contenido),
            FechaActualizacion = CURRENT_TIMESTAMP
        `,
        [
            reunionId,
            seccion,
            JSON.stringify(contenido)
        ]
    );

}


/*
 * Fecha de hoy en formato YYYY-MM-DD (hora local del servidor),
 * usada para decidir si un compromiso está vencido. Comparar
 * fechas como texto ISO (en vez de new Date(fechaLimite) < new
 * Date()) evita que un compromiso con vencimiento "hoy" aparezca
 * vencido desde la medianoche UTC: con esto sigue vigente hasta
 * las 23:59 del día en curso.
 */
function hoyLocalISO() {

    const d =
        new Date();

    const mes =
        String(d.getMonth() + 1).padStart(2, "0");

    const dia =
        String(d.getDate()).padStart(2, "0");

    return `${d.getFullYear()}-${mes}-${dia}`;

}


/*
 * Compatibilidad con compromisos guardados antes del cambio de
 * esquema, cuando se guardaba "colaboradores": [nombre] en vez
 * de usuarioAsignadoId. Solo existen en un puñado de reuniones
 * viejas (anteriores a la migración a la tabla `compromisos`);
 * los compromisos nuevos siempre traen usuarioAsignadoId desde
 * el formulario. Sin esto, esos compromisos se heredan sin
 * responsable (aparecen con "?" en la tarjeta).
 */
const NOMBRE_LEGACY_A_USUARIO_ID = {

    "Adán Bustamante": 1,
    "Juan Carlos Alcaraz Huerta": 3,
    "Marcos Soliz": 7,
    "Carlos Alcaraz": 3

};


/*
 * Convierte filas de la tabla `compromisos` al formato JSON de
 * la sección de compromisos de una reunión, guardando su
 * CompromisoId en `llaveOrigen` (compromisoModuloId o
 * compromisoOrigenId) para que, al finalizar la reunión que los
 * hereda, no se dupliquen (ver resincronizarCompromisos e
 * insertarCompromisoDeReunion).
 */
async function filasACompromisosHeredados(
    connection,
    rows,
    llaveOrigen
) {

    const responsablesPorCompromiso =
        await cargarResponsablesDeCompromisos(
            connection,
            rows.map((row) => row.CompromisoId)
        );


    return rows.map(
        (row) => {

            const vencido =
                row.FechaLimite &&
                row.FechaLimite < hoyLocalISO();

            return {

                id:
                    crypto.randomUUID(),

                [llaveOrigen]:
                    row.CompromisoId,

                descripcion:
                    row.Descripcion ||
                    row.Titulo,

                usuarioAsignadoId:
                    row.UsuarioAsignadoId,

                usuarioAsignadoNombre:
                    row.ResponsableNombre,

                responsables:
                    responsablesPorCompromiso.get(row.CompromisoId) ||
                    [
                        {
                            id: row.UsuarioAsignadoId,
                            nombre: row.ResponsableNombre
                        }
                    ],

                personasInvolucradas:
                    parsearPersonasInvolucradas(
                        row.PersonasInvolucradas
                    ),

                fechaInicio:
                    row.FechaInicio,

                fechaLimite:
                    row.FechaLimite,

                /* re-agendas y actividad de origen (ver combinarReagendas) */
                ...(
                    parsearReagendas(row.Reagendas).length > 0
                        ? {
                            fechaLimiteOriginal:
                                row.FechaLimiteOriginal,
                            reagendas:
                                parsearReagendas(row.Reagendas)
                        }
                        : {}
                ),

                ...(
                    row.OrigenReunionId
                        ? {
                            origenReunionId:
                                row.OrigenReunionId,
                            origenObjetivoId:
                                row.OrigenObjetivoId,
                            origenPuntoId:
                                row.OrigenPuntoId
                        }
                        : {}
                ),

                estado:
                    STATUS_A_ESTADO[row.Status] ||
                    "pendiente",

                prioridad:
                    row.Prioridad ||
                    "media",

                ...(
                    vencido
                        ? { vencidoInformativo: true }
                        : {}
                )

            };

        }
    );

}


/*
 * Compromisos de la reunión de origen que siguen abiertos
 * (pendiente / en progreso), leídos de la tabla `compromisos`
 * y no del JSON de reunion_secciones: la tabla refleja lo que
 * se haya cambiado desde el módulo después de la reunión (p. ej.
 * un compromiso ya completado ahí no se vuelve a heredar como
 * pendiente).
 *
 * Devuelve null si la reunión no tiene ninguna fila en la tabla
 * (reuniones viejas, de antes de migrar compromisos a la tabla):
 * en ese caso se hereda del JSON como antes.
 */
async function obtenerCompromisosReunionPendientes(
    connection,
    reunionOrigenId
) {

    const [totalRows] =
        await connection.execute(
            `
            SELECT COUNT(*) AS Total
            FROM compromisos
            WHERE ReunionId = ?
            `,
            [
                reunionOrigenId
            ]
        );


    if (Number(totalRows[0].Total) === 0) {

        return null;

    }


    const [rows] =
        await connection.execute(
            `
            SELECT
                c.CompromisoId,
                c.Titulo,
                c.Descripcion,
                c.PersonasInvolucradas,
                c.Prioridad,
                c.Status,
                DATE_FORMAT(c.FechaInicioEstimada, '%Y-%m-%d') AS FechaInicio,
                DATE_FORMAT(c.FechaFinEstimada, '%Y-%m-%d') AS FechaLimite,
                DATE_FORMAT(c.FechaFinOriginal, '%Y-%m-%d') AS FechaLimiteOriginal,
                c.Reagendas,
                c.OrigenReunionId,
                c.OrigenObjetivoId,
                c.OrigenPuntoId,
                u.id AS UsuarioAsignadoId,
                u.nombre AS ResponsableNombre
            FROM compromisos c
            INNER JOIN usuarios u
                ON u.id = c.UsuarioAsignadoId
            WHERE
                c.ReunionId = ?
                AND c.Status IN (1, 2)
            ORDER BY
                c.CompromisoId ASC
            `,
            [
                reunionOrigenId
            ]
        );


    return filasACompromisosHeredados(
        connection,
        rows,
        "compromisoOrigenId"
    );

}


/*
 * Compromisos creados desde el módulo (ReunionId NULL) que
 * siguen abiertos (pendiente / en progreso) y cuyo responsable
 * es del mismo equipo (departamento y área) que el creador de
 * la reunión destino: el mismo criterio de "equipo" con el que
 * se elige la reunión de origen.
 *
 * Se convierten al formato JSON de la sección de compromisos,
 * guardando compromisoModuloId para que al finalizar la reunión
 * se borre la fila original (ver insertarCompromisoDeReunion).
 */
async function obtenerCompromisosModuloPendientes(
    connection,
    usuarioCreadorId
) {

    const [rows] =
        await connection.execute(
            `
            SELECT
                c.CompromisoId,
                c.Titulo,
                c.Descripcion,
                c.PersonasInvolucradas,
                c.Prioridad,
                c.Status,
                DATE_FORMAT(c.FechaInicioEstimada, '%Y-%m-%d') AS FechaInicio,
                DATE_FORMAT(c.FechaFinEstimada, '%Y-%m-%d') AS FechaLimite,
                DATE_FORMAT(c.FechaFinOriginal, '%Y-%m-%d') AS FechaLimiteOriginal,
                c.Reagendas,
                c.OrigenReunionId,
                c.OrigenObjetivoId,
                c.OrigenPuntoId,
                u.id AS UsuarioAsignadoId,
                u.nombre AS ResponsableNombre
            FROM compromisos c
            INNER JOIN usuarios u
                ON u.id = c.UsuarioAsignadoId
            INNER JOIN usuarios uDestino
                ON uDestino.id = ?
            WHERE
                c.ReunionId IS NULL
                AND c.Status IN (1, 2)
                AND u.departamento = uDestino.departamento
                AND u.area = uDestino.area
            ORDER BY
                c.FechaFinEstimada ASC
            `,
            [
                usuarioCreadorId
            ]
        );


    return filasACompromisosHeredados(
        connection,
        rows,
        "compromisoModuloId"
    );

}


/*
 * Agrega los compromisos del módulo a la lista de la reunión,
 * saltando los que ya estén (mismo compromisoModuloId) para que
 * llamar dos veces a heredar-pendientes no los duplique.
 */
function agregarCompromisosModulo(
    compromisos,
    compromisosModulo
) {

    const yaIncluidos =
        new Set(
            compromisos
                .map(
                    (compromiso) =>
                        Number(compromiso.compromisoModuloId)
                )
                .filter(Boolean)
        );


    return [
        ...compromisos,
        ...compromisosModulo.filter(
            (compromiso) =>
                !yaIncluidos.has(
                    Number(compromiso.compromisoModuloId)
                )
        )
    ];

}


app.post(
    "/api/reuniones/:id/heredar-pendientes",
    async (req, res) => {

        let connection;

        try {

            const reunionId =
                Number(
                    req.params.id
                );


            if (!reunionId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de reunión no válido."

                    });

            }


            if (
                !await validarAccesoReunion(
                    req,
                    res,
                    reunionId
                )
            ) {

                return;

            }


            connection =
                await db.getConnection();

            await connection.beginTransaction();


            /* =================================================
               REUNIÓN DESTINO (para saber si quiere compromisos)
               ================================================= */

            const [
                destinoRows
            ] =
                await connection.execute(
                    `
                    SELECT HeredarCompromisos, UsuarioCreadorId
                    FROM reuniones
                    WHERE ReunionId = ?
                    LIMIT 1
                    `,
                    [
                        reunionId
                    ]
                );


            if (destinoRows.length === 0) {

                await connection.rollback();

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "La reunión no existe."

                    });

            }


            const heredarCompromisos =
                Number(
                    destinoRows[0].HeredarCompromisos
                ) === 1;

            const usuarioCreadorId =
                destinoRows[0].UsuarioCreadorId;


            /* =================================================
               REUNIÓN ORIGEN: la última finalizada sin heredar,
               DEL MISMO EQUIPO (departamento y área del creador).
               ---------------------------------------------------
               Antes esta búsqueda era global (cualquier reunión
               finalizada sin consumir, de cualquier equipo), así
               que la reunión nueva de un departamento le podía
               "robar" los pendientes a la de otro completamente
               ajeno, dejando a ambos con datos incorrectos.

               Se corrigió filtrando por el mismo UsuarioCreadorId,
               pero eso era demasiado estricto: dos compañeros del
               mismo equipo que alternan quién crea la reunión
               recurrente dejaban de heredarse pendientes entre sí.
               Se compara por departamento/área del creador (mismo
               equipo) en vez de exigir el mismo usuario exacto.
               ================================================= */

            const [
                origenRows
            ] =
                await connection.execute(
                    `
                    SELECT r.ReunionId, r.FechaInicio
                    FROM reuniones r
                    INNER JOIN usuarios uOrigen
                        ON uOrigen.id = r.UsuarioCreadorId
                    INNER JOIN usuarios uDestino
                        ON uDestino.id = ?
                    WHERE
                        r.Estado = 'Finalizada'
                        AND r.PendientesConsumidos = 0
                        AND uOrigen.departamento = uDestino.departamento
                        AND uOrigen.area = uDestino.area
                    ORDER BY
                        r.FechaInicio DESC
                    LIMIT 1
                    `,
                    [
                        usuarioCreadorId
                    ]
                );


            const compromisosModulo =
                heredarCompromisos
                    ? await obtenerCompromisosModuloPendientes(
                        connection,
                        usuarioCreadorId
                    )
                    : [];


            if (origenRows.length === 0) {

                if (compromisosModulo.length === 0) {

                    await connection.commit();

                    return res.json({

                        ok: true,

                        aplicado:
                            false

                    });

                }


                /*
                 * Sin reunión anterior de la cual heredar, solo
                 * se agregan los compromisos del módulo a los que
                 * la reunión destino ya tenga (no se sobreescribe).
                 */

                const [
                    destinoSeccionRows
                ] =
                    await connection.execute(
                        `
                        SELECT Seccion, Contenido
                        FROM reunion_secciones
                        WHERE
                            ReunionId = ?
                            AND Seccion = 'compromisos'
                        `,
                        [
                            reunionId
                        ]
                    );


                const compromisosActuales =
                    contenidoDeSeccion(
                        destinoSeccionRows,
                        "compromisos",
                        []
                    );


                const compromisosCombinados =
                    agregarCompromisosModulo(
                        Array.isArray(compromisosActuales)
                            ? compromisosActuales
                            : [],
                        compromisosModulo
                    );


                await guardarSeccionReunion(
                    connection,
                    reunionId,
                    "compromisos",
                    compromisosCombinados
                );


                await connection.commit();

                return res.json({

                    ok: true,

                    aplicado:
                        true,

                    reunionOrigenId:
                        null,

                    objetivos:
                        0,

                    compromisos:
                        compromisosCombinados.length

                });

            }


            const reunionOrigenId =
                origenRows[0].ReunionId;

            const reunionOrigenFecha =
                origenRows[0].FechaInicio;


            const [
                seccionRows
            ] =
                await connection.execute(
                    `
                    SELECT Seccion, Contenido
                    FROM reunion_secciones
                    WHERE
                        ReunionId = ?
                        AND Seccion IN ('objetivos', 'compromisos', 'desarrollo')
                    `,
                    [
                        reunionOrigenId
                    ]
                );


            const objetivos =
                contenidoDeSeccion(
                    seccionRows,
                    "objetivos",
                    []
                );

            const compromisos =
                contenidoDeSeccion(
                    seccionRows,
                    "compromisos",
                    []
                );

            const desarrollo =
                contenidoDeSeccion(
                    seccionRows,
                    "desarrollo",
                    {}
                );


            /* =================================================
               OBJETIVOS PENDIENTES (con id nuevo)
               ================================================= */

            const objetivosViejosPendientes =
                (
                    Array.isArray(objetivos)
                        ? objetivos
                        : []
                ).filter(
                    (objetivo) =>
                        !objetivo.done
                );


            const mapaObjetivos =
                {};

            const objetivosNuevos =
                objetivosViejosPendientes.map(
                    (objetivo) => {

                        const nuevoId =
                            crypto.randomUUID();

                        mapaObjetivos[objetivo.id] =
                            nuevoId;

                        return {

                            id:
                                nuevoId,

                            texto:
                                objetivo.texto,

                            done:
                                false,

                            /*
                             * Los responsables asignados al crear
                             * el objetivo viajan con él a la
                             * siguiente reunión (ver visor de
                             * actividades).
                             */
                            ...(
                                obtenerResponsablesObjetivo(objetivo).length > 0
                                    ? {
                                        responsables:
                                            obtenerResponsablesObjetivo(
                                                objetivo
                                            )
                                    }
                                    : {}
                            )

                        };

                    }
                );


            /* =================================================
               COMPROMISOS PENDIENTES (con id nuevo)
               ================================================= */

            /*
             * Los compromisos vencidos se siguen heredando reunión
             * tras reunión mientras no se marquen como completados:
             * solo completarlos los saca de la herencia.
             *
             * Se leen de la tabla (ver
             * obtenerCompromisosReunionPendientes); el JSON de la
             * reunión de origen solo se usa con reuniones viejas
             * que no tienen sus compromisos en la tabla.
             */

            const compromisosOrigenTabla =
                heredarCompromisos
                    ? await obtenerCompromisosReunionPendientes(
                        connection,
                        reunionOrigenId
                    )
                    : null;


            let compromisosNuevos =
                compromisosOrigenTabla ||
                [];


            const compromisosOrigen =
                heredarCompromisos &&
                !compromisosOrigenTabla
                    ? (
                        Array.isArray(compromisos)
                            ? compromisos
                            : []
                    ).filter(
                        (compromiso) =>
                            compromiso.estado !== "completado"
                    )
                    : [];


            for (const compromiso of compromisosOrigen) {

                const vencido =
                    compromiso.fechaLimite &&
                    compromiso.fechaLimite < hoyLocalISO();


                let usuarioAsignadoId =
                    compromiso.usuarioAsignadoId;

                let usuarioAsignadoNombre =
                    compromiso.usuarioAsignadoNombre;


                if (
                    !usuarioAsignadoId &&
                    compromiso.colaboradores?.[0]
                ) {

                    const idLegacy =
                        NOMBRE_LEGACY_A_USUARIO_ID[
                            compromiso.colaboradores[0]
                        ];

                    if (idLegacy) {

                        const [
                            usuarioRows
                        ] =
                            await connection.execute(
                                `
                                SELECT id, nombre
                                FROM usuarios
                                WHERE id = ?
                                LIMIT 1
                                `,
                                [
                                    idLegacy
                                ]
                            );

                        if (usuarioRows.length > 0) {

                            usuarioAsignadoId =
                                usuarioRows[0].id;

                            usuarioAsignadoNombre =
                                usuarioRows[0].nombre;

                        }

                    }

                }


                compromisosNuevos.push({

                    ...compromiso,

                    id:
                        crypto.randomUUID(),

                    usuarioAsignadoId:
                        usuarioAsignadoId,

                    usuarioAsignadoNombre:
                        usuarioAsignadoNombre,

                    ...(
                        vencido
                            ? { vencidoInformativo: true }
                            : {}
                    )

                });

            }


            /*
             * Compromisos del módulo (sin reunión) del mismo
             * equipo. Si alguno ya venía heredado de la reunión
             * de origen, no se vuelve a agregar.
             */

            compromisosNuevos =
                agregarCompromisosModulo(
                    compromisosNuevos,
                    compromisosModulo
                );


            /* =================================================
               DESARROLLO PENDIENTE (bloques al 100% se quitan)
               ================================================= */

            const desarrolloNuevo =
                {};

            objetivosViejosPendientes.forEach(
                (objetivoViejo) => {

                    const bloques =
                        desarrollo[objetivoViejo.id];

                    if (!bloques) {

                        return;

                    }


                    const bloquesVigentes =
                        bloques
                            .filter(
                                (bloque) =>
                                    !(
                                        bloque.tipo === "punto" &&
                                        bloque.avance === 100
                                    )
                            )
                            .map(
                                (bloque) => ({

                                    ...bloque,

                                    id:
                                        crypto.randomUUID(),

                                    /*
                                     * Reuniones anteriores a que
                                     * se empezara a guardar
                                     * fechaCreacion por punto no
                                     * la traen: se usa la fecha
                                     * de la reunión de origen
                                     * como referencia.
                                     */
                                    ...(
                                        bloque.tipo === "punto" &&
                                        !bloque.fechaCreacion
                                            ? { fechaCreacion: reunionOrigenFecha }
                                            : {}
                                    )

                                })
                            );


                    desarrolloNuevo[
                        mapaObjetivos[objetivoViejo.id]
                    ] =
                        agruparPorPrioridad(
                            bloquesVigentes
                        );

                }
            );


            /* =================================================
               GUARDAR EN LA REUNIÓN DESTINO
               ================================================= */

            await guardarSeccionReunion(
                connection,
                reunionId,
                "objetivos",
                objetivosNuevos
            );

            await guardarSeccionReunion(
                connection,
                reunionId,
                "compromisos",
                compromisosNuevos
            );

            await guardarSeccionReunion(
                connection,
                reunionId,
                "desarrollo",
                desarrolloNuevo
            );


            await connection.execute(
                `
                UPDATE reuniones
                SET PendientesConsumidos = 1
                WHERE ReunionId = ?
                `,
                [
                    reunionOrigenId
                ]
            );

            await connection.execute(
                `
                UPDATE reuniones
                SET PendientesOrigenId = ?
                WHERE ReunionId = ?
                `,
                [
                    reunionOrigenId,
                    reunionId
                ]
            );


            await connection.commit();


            return res.json({

                ok: true,

                aplicado:
                    true,

                reunionOrigenId:
                    reunionOrigenId,

                objetivos:
                    objetivosNuevos.length,

                compromisos:
                    compromisosNuevos.length

            });

        }
        catch (error) {

            if (connection) {

                await connection.rollback();

            }


            console.error(
                "ERROR AL HEREDAR PENDIENTES:",
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible heredar los pendientes.",

                    error:
                        error.message

                });

        }
        finally {

            if (connection) {

                connection.release();

            }

        }

    }
);


/* =========================================================
   VISOR DE ACTIVIDADES POR USUARIO
   ========================================================= */

/*
 * Objetivos asignados a un usuario (está entre los "responsables"
 * del objetivo en el JSON de la sección "objetivos"; un objetivo
 * puede tener varios) con el avance de sus puntos de
 * desarrollo, para que cada quien vea sus actividades sin abrir
 * el reporte completo de la junta.
 *
 * Solo se leen reuniones cuyos pendientes todavía no se heredaron
 * (PendientesConsumidos = 0): cuando una reunión hereda, los
 * objetivos pendientes se copian a la nueva con otro id, así que
 * la reunión anterior ya no representa el estado actual y
 * mostrarla duplicaría las actividades.
 *
 * Por defecto se consulta al propio solicitante. ?usuarioId=
 * permite ver a otro: administrador a cualquiera, líder solo a
 * usuarios de su mismo departamento, operador a nadie más.
 */

/*
 * Responsables de un objetivo como arreglo [{ id, nombre }].
 * Los objetivos asignados antes de permitir varios responsables
 * traen un solo usuarioAsignadoId / usuarioAsignadoNombre (mismo
 * criterio que js/utils/responsables.js en el frontend).
 */
function obtenerResponsablesObjetivo(
    objetivo
) {

    if (Array.isArray(objetivo?.responsables)) {

        return objetivo.responsables;

    }


    if (objetivo?.usuarioAsignadoId) {

        return [
            {
                id:
                    objetivo.usuarioAsignadoId,

                nombre:
                    objetivo.usuarioAsignadoNombre ||
                    "?"
            }
        ];

    }


    return [];

}


function calcularAvanceObjetivo(
    bloques
) {

    const puntos =
        (
            Array.isArray(bloques)
                ? bloques
                : []
        ).filter(
            (bloque) =>
                bloque.tipo === "punto"
        );


    const avance =
        puntos.length === 0
            ? 0
            : Math.round(
                puntos.reduce(
                    (suma, punto) =>
                        suma + (Number(punto.avance) || 0),
                    0
                ) / puntos.length
            );


    return {

        puntos:
            puntos.map(
                (punto) => ({

                    id:
                        punto.id || null,

                    texto:
                        punto.texto || "",

                    avance:
                        Number(punto.avance) || 0,

                    prioridad:
                        Boolean(punto.prioridad),

                    /* fecha de la reunión en que se creó el punto */
                    fechaCreacion:
                        punto.fechaCreacion || null,

                    compromisoCreado:
                        Boolean(punto.compromisoCreado)

                })
            ),

        avance:
            avance,

        completado:
            puntos.length > 0 &&
            puntos.every(
                (punto) =>
                    (Number(punto.avance) || 0) === 100
            )

    };

}


app.get(
    "/api/actividades",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!usuarioSolicitante) {

                return res
                    .status(401)
                    .json({

                        ok: false,

                        mensaje:
                            "No fue posible identificar al usuario."

                    });

            }


            const usuarioId =
                Number(req.query.usuarioId) ||
                usuarioSolicitante.id;


            if (
                usuarioId !== usuarioSolicitante.id &&
                !esAdmin(usuarioSolicitante)
            ) {

                if (usuarioSolicitante.rol !== "lider") {

                    return respuestaSinPermiso(res);

                }


                const [consultadoRows] =
                    await db.execute(
                        `
                        SELECT departamento
                        FROM usuarios
                        WHERE id = ?
                        LIMIT 1
                        `,
                        [
                            usuarioId
                        ]
                    );


                if (
                    consultadoRows.length === 0 ||
                    String(consultadoRows[0].departamento || "").trim() !==
                        String(usuarioSolicitante.departamento || "").trim()
                ) {

                    return respuestaSinPermiso(res);

                }

            }


            const [rows] =
                await db.execute(
                    `
                    SELECT
                        r.ReunionId,
                        r.Titulo,
                        r.FechaInicio,
                        r.Estado,
                        rs.Seccion,
                        rs.Contenido
                    FROM reuniones r
                    INNER JOIN reunion_secciones rs
                        ON rs.ReunionId = r.ReunionId
                        AND rs.Seccion IN ('objetivos', 'desarrollo')
                    WHERE
                        r.Estado IN ('En curso', 'Finalizada')
                        AND r.PendientesConsumidos = 0
                    ORDER BY
                        r.FechaInicio DESC
                    `
                );


            /*
             * Agrupar las dos secciones de cada reunión.
             */

            const reuniones =
                new Map();

            rows.forEach(
                (row) => {

                    if (!reuniones.has(row.ReunionId)) {

                        reuniones.set(
                            row.ReunionId,
                            {
                                reunion: row,
                                filas: []
                            }
                        );

                    }

                    reuniones
                        .get(row.ReunionId)
                        .filas
                        .push(row);

                }
            );


            const actividades =
                [];

            reuniones.forEach(
                ({ reunion, filas }) => {

                    let objetivos;
                    let desarrollo;

                    try {

                        objetivos =
                            contenidoDeSeccion(
                                filas,
                                "objetivos",
                                []
                            );

                        desarrollo =
                            contenidoDeSeccion(
                                filas,
                                "desarrollo",
                                {}
                            );

                    }
                    catch (error) {

                        console.error(
                            `ERROR PARSEANDO SECCIONES DE LA REUNIÓN ${reunion.ReunionId}:`,
                            error
                        );

                        return;

                    }


                    (
                        Array.isArray(objetivos)
                            ? objetivos
                            : []
                    )
                        .filter(
                            (objetivo) =>
                                obtenerResponsablesObjetivo(objetivo).some(
                                    (responsable) =>
                                        Number(responsable.id) === usuarioId
                                )
                        )
                        .forEach(
                            (objetivo) => {

                                actividades.push({

                                    /*
                                     * Los demás responsables del
                                     * mismo objetivo, para mostrar
                                     * con quién se comparte.
                                     */
                                    compartidoCon:
                                        obtenerResponsablesObjetivo(objetivo)
                                            .filter(
                                                (responsable) =>
                                                    Number(responsable.id) !== usuarioId
                                            )
                                            .map(
                                                (responsable) =>
                                                    responsable.nombre
                                            ),

                                    reunionId:
                                        reunion.ReunionId,

                                    reunionTitulo:
                                        reunion.Titulo,

                                    reunionFecha:
                                        reunion.FechaInicio,

                                    reunionEstado:
                                        reunion.Estado,

                                    objetivoId:
                                        objetivo.id,

                                    texto:
                                        objetivo.texto,

                                    /* para precargar el compromiso al convertirla */
                                    responsables:
                                        obtenerResponsablesObjetivo(objetivo),

                                    ...calcularAvanceObjetivo(
                                        desarrollo?.[objetivo.id]
                                    )

                                });

                            }
                        );

                }
            );


            /*
             * Puntos ya convertidos en compromiso desde este
             * módulo (en el JSON de la reunión solo quedan marcados
             * los convertidos dentro de la reunión). Se busca por
             * objetivo + punto, sin importar la reunión: al heredarse
             * a la siguiente reunión conservan sus ids. Si la base
             * de datos aún no tiene las columnas de origen,
             * simplemente no se marcan.
             */
            const objetivoIds =
                [
                    ...new Set(
                        actividades
                            .map(
                                (actividad) => actividad.objetivoId
                            )
                            .filter(Boolean)
                            .map(String)
                    )
                ];

            if (objetivoIds.length > 0) {

                try {

                    const [convertidos] =
                        await db.query(
                            `
                            SELECT OrigenObjetivoId, OrigenPuntoId
                            FROM compromisos
                            WHERE
                                OrigenObjetivoId IN (?)
                                AND OrigenPuntoId IS NOT NULL
                            `,
                            [
                                objetivoIds
                            ]
                        );

                    const llaves =
                        new Set(
                            convertidos.map(
                                (fila) =>
                                    `${fila.OrigenObjetivoId}|${fila.OrigenPuntoId}`
                            )
                        );

                    actividades.forEach(
                        (actividad) => {

                            actividad.puntos.forEach(
                                (punto) => {

                                    if (
                                        llaves.has(
                                            `${actividad.objetivoId}|${punto.id}`
                                        )
                                    ) {

                                        punto.compromisoCreado =
                                            true;

                                    }

                                }
                            );

                        }
                    );

                }
                catch (error) {

                    if (error.code !== "ER_BAD_FIELD_ERROR") {

                        throw error;

                    }

                }

            }


            return res.json({

                ok: true,

                usuarioId:
                    usuarioId,

                actividades:
                    actividades

            });

        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER ACTIVIDADES:",
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible obtener las actividades.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   RESINCRONIZAR COMPROMISOS DE UNA REUNIÓN FINALIZADA
   ========================================================= */

/*
 * Solo aplica mientras la reunión sigue dentro de su ventana
 * de edición (terminada el mismo día calendario). Se usa desde
 * la vista de Archivo cuando esta editable: cada guardado de
 * compromisos vuelve a reflejar el arreglo completo en la
 * tabla `compromisos` (se borra y reinserta, ver
 * resincronizarCompromisos).
 */

app.put(
    "/api/reuniones/:id/compromisos",
    async (req, res) => {

        let connection;

        try {

            const reunionId =
                Number(
                    req.params.id
                );


            if (!reunionId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de reunión no válido."

                    });

            }


            if (
                !await validarAccesoReunion(
                    req,
                    res,
                    reunionId
                )
            ) {

                return;

            }


            const compromisos =
                Array.isArray(
                    req.body.compromisos
                )
                    ? req.body.compromisos
                    : [];


            const [reuniones] =
                await db.execute(
                    `
                    SELECT
                        Estado,
                        FechaFinalizacion
                    FROM reuniones
                    WHERE ReunionId = ?
                    LIMIT 1
                    `,
                    [
                        reunionId
                    ]
                );


            if (reuniones.length === 0) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "Reunión no encontrada."

                    });

            }


            const reunion =
                reuniones[0];


            const finalizadaHoy =
                reunion.Estado === "Finalizada" &&
                reunion.FechaFinalizacion &&
                new Date(reunion.FechaFinalizacion).toDateString() ===
                    new Date().toDateString();


            if (!finalizadaHoy) {

                return res
                    .status(403)
                    .json({

                        ok: false,

                        mensaje:
                            "La ventana de edición para esta reunión ya cerró."

                    });

            }


            connection =
                await db.getConnection();


            await connection.beginTransaction();


            await resincronizarCompromisos(
                connection,
                reunionId,
                compromisos
            );


            await connection.commit();


            return res.json({

                ok: true,

                mensaje:
                    "Compromisos actualizados correctamente."

            });

        }
        catch (error) {

            if (connection) {

                await connection.rollback();

            }


            console.error(
                "ERROR AL RESINCRONIZAR COMPROMISOS:",
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        mensajeFaltaMigracionCompromisos(error) ||
                            "No fue posible actualizar los compromisos.",

                    error:
                        error.message

                });

        }
        finally {

            if (connection) {

                connection.release();

            }

        }

    }
);


/* =========================================================
   GUARDAR PARTICIPANTES DE UNA REUNIÓN
   ========================================================= */

app.post(
    "/api/reuniones/:id/participantes",
    async (req, res) => {

        let connection;

        try {

            const reunionId =
                Number(
                    req.params.id
                );


            const usuarios =
                Array.isArray(
                    req.body.usuarios
                )
                    ? req.body.usuarios
                    : [];


            /* =============================================
               VALIDAR REUNIÓN
               ============================================= */

            if (!reunionId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de reunión no válido."

                    });

            }


            if (
                !await validarAccesoReunion(
                    req,
                    res,
                    reunionId
                )
            ) {

                return;

            }


            /* =============================================
               VALIDAR PARTICIPANTES
               ============================================= */

            if (
                usuarios.length === 0
            ) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "No se recibieron participantes."

                    });

            }


            connection =
                await db.getConnection();


            await connection.beginTransaction();


            /* =============================================
               INSERTAR PARTICIPANTES
               ============================================= */

            for (
                const usuarioId of usuarios
            ) {

                const idUsuario =
                    Number(
                        usuarioId
                    );


                if (!idUsuario) {

                    continue;

                }


                await connection.execute(
                    `
                    INSERT INTO reunion_participantes
                    (
                        ReunionId,
                        UsuarioId,
                        Asistio
                    )
                    VALUES
                    (
                        ?,
                        ?,
                        0
                    )
                    ON DUPLICATE KEY UPDATE
                        Asistio = Asistio
                    `,
                    [
                        reunionId,
                        idUsuario
                    ]
                );

            }


            await connection.commit();


            return res
                .status(201)
                .json({

                    ok: true,

                    mensaje:
                        "Participantes guardados correctamente."

                });

        }
        catch (error) {

            if (connection) {

                await connection.rollback();

            }


            console.error(
                "ERROR AL GUARDAR PARTICIPANTES:",
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible guardar los participantes.",

                    error:
                        error.message

                });

        }
        finally {

            if (connection) {

                connection.release();

            }

        }

    }
);

function escaparHTMLInvitacion(valor) {
    return String(valor ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function formatoFechaInvitacion(valor) {
    const coincidencia = String(valor || "").match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    if (!coincidencia) return String(valor || "Por confirmar");
    return `${coincidencia[3]}/${coincidencia[2]}/${coincidencia[1]} ${coincidencia[4]}:${coincidencia[5]}`;
}

app.post("/api/reuniones/:id/enviar-invitaciones", async (req, res) => {
    try {
        const reunionId = Number(req.params.id);
        if (!reunionId) return res.status(400).json({ ok: false, mensaje: "ID de reunión no válido." });
        if (!await validarAccesoReunion(req, res, reunionId)) return;

        const [reuniones] = await db.execute(
            `SELECT r.ReunionId, r.Titulo,
                    DATE_FORMAT(r.FechaInicio, '%Y-%m-%d %H:%i:%s') AS FechaInicio,
                    DATE_FORMAT(r.FechaFin, '%Y-%m-%d %H:%i:%s') AS FechaFin,
                    r.Lugar, r.Estado, creador.nombre AS Organizador
             FROM reuniones r
             LEFT JOIN usuarios creador ON creador.id = r.UsuarioCreadorId
             WHERE r.ReunionId = ? LIMIT 1`, [reunionId]
        );
        if (!reuniones.length) return res.status(404).json({ ok: false, mensaje: "Reunión no encontrada." });
        const reunion = reuniones[0];
        if (reunion.Estado !== "Programada") {
            return res.status(400).json({ ok: false, mensaje: "Las invitaciones solo se envían al programar una reunión." });
        }

        const [participantes] = await db.execute(
            `SELECT u.nombre, u.correo_electronico
             FROM reunion_participantes rp
             INNER JOIN usuarios u ON u.id = rp.UsuarioId
             WHERE rp.ReunionId = ?
             ORDER BY u.nombre`, [reunionId]
        );
        if (!participantes.length) {
            return res.status(400).json({ ok: false, mensaje: "La reunión no tiene personas involucradas." });
        }

        const destinatariosPorCorreo = new Map();
        participantes.forEach((persona) => {
            const correo = String(persona.correo_electronico || "").trim();
            if (correo && !destinatariosPorCorreo.has(correo.toLowerCase())) {
                destinatariosPorCorreo.set(correo.toLowerCase(), {
                    ...persona,
                    correo_electronico: correo
                });
            }
        });
        const destinatarios = Array.from(destinatariosPorCorreo.values());
        const sinCorreo = participantes
            .filter((persona) => !String(persona.correo_electronico || "").trim())
            .map((persona) => persona.nombre);
        if (!destinatarios.length) {
            return res.status(400).json({ ok: false, mensaje: "Ninguno de los participantes tiene correo electrónico registrado." });
        }

        const titulo = String(reunion.Titulo || "Reunión FLOW").trim();
        const inicio = formatoFechaInvitacion(reunion.FechaInicio);
        const fin = formatoFechaInvitacion(reunion.FechaFin);
        const listaPersonas = participantes
            .map((persona) => `<li>${escaparHTMLInvitacion(persona.nombre)}</li>`)
            .join("");
        const textoParticipantes = participantes
            .map((persona) => `- ${persona.nombre}`)
            .join("\n");
        const transportador = crearTransportadorCorreo();
        const from = String(process.env.SMTP_FROM || process.env.SMTP_USER).trim();

        const resultados = await Promise.all(destinatarios.map(async (persona) => {
            const correoNormalizado = persona.correo_electronico.toLowerCase();
            const [reserva] = await db.execute(
                `INSERT IGNORE INTO reunion_invitaciones
                    (ReunionId, CorreoNormalizado, CorreoDestino, Estado)
                 VALUES (?, ?, ?, 'enviando')`,
                [reunionId, correoNormalizado, persona.correo_electronico]
            );

            if (!reserva.affectedRows) {
                return {
                    correo: persona.correo_electronico,
                    enviado: false,
                    omitido: true
                };
            }

            try {
                await transportador.sendMail({
                    from,
                    to: persona.correo_electronico,
                    subject: `Invitación a reunión: ${titulo}`,
                    text: `Hola ${persona.nombre},\n\nHas sido invitado(a) a la reunión "${titulo}".\n\nFecha y hora de inicio: ${inicio}\nFecha y hora de término: ${fin}\nLugar: ${reunion.Lugar || "Por confirmar"}\nOrganizador: ${reunion.Organizador || "FLOW"}\n\nPersonas involucradas:\n${textoParticipantes}\n\nEste mensaje fue generado automáticamente por FLOW.`,
                    html: `<div style="font-family:Arial,sans-serif;color:#15384d;line-height:1.55;max-width:680px;margin:auto"><h2 style="color:#08749a">Invitación a reunión</h2><p>Hola ${escaparHTMLInvitacion(persona.nombre)}, has sido invitado(a) a la siguiente reunión:</p><h3>${escaparHTMLInvitacion(titulo)}</h3><p><strong>Fecha y hora de inicio:</strong> ${escaparHTMLInvitacion(inicio)}<br><strong>Fecha y hora de término:</strong> ${escaparHTMLInvitacion(fin)}<br><strong>Lugar:</strong> ${escaparHTMLInvitacion(reunion.Lugar || "Por confirmar")}<br><strong>Organizador:</strong> ${escaparHTMLInvitacion(reunion.Organizador || "FLOW")}</p><p><strong>Personas involucradas:</strong></p><ul>${listaPersonas}</ul><hr><small>Este mensaje fue generado automáticamente por FLOW.</small></div>`
                });
                await db.execute(
                    `UPDATE reunion_invitaciones
                     SET Estado = 'enviado', DetalleError = NULL
                     WHERE ReunionId = ? AND CorreoNormalizado = ?`,
                    [reunionId, correoNormalizado]
                );
                return { correo: persona.correo_electronico, enviado: true };
            } catch (error) {
                console.error(`ERROR ENVIANDO INVITACIÓN A ${persona.correo_electronico}:`, error);
                try {
                    await db.execute(
                        `UPDATE reunion_invitaciones
                         SET Estado = 'fallido', DetalleError = ?
                         WHERE ReunionId = ? AND CorreoNormalizado = ?`,
                        [String(error.message || error).slice(0, 500), reunionId, correoNormalizado]
                    );
                } catch (errorRegistro) {
                    console.error("No fue posible guardar el resultado de la invitación:", errorRegistro);
                }
                return { correo: persona.correo_electronico, enviado: false };
            }
        }));

        const enviados = resultados.filter((item) => item.enviado).map((item) => item.correo);
        const fallidos = resultados.filter((item) => !item.enviado && !item.omitido).map((item) => item.correo);
        const omitidos = resultados.filter((item) => item.omitido).map((item) => item.correo);
        const yaProcesado = omitidos.length > 0 && enviados.length === 0 && fallidos.length === 0;
        return res.json({
            ok: true,
            mensaje: yaProcesado
                ? "La invitación ya está procesada o en curso; no se enviaron correos duplicados."
                : fallidos.length
                    ? "La reunión quedó programada, pero algunas invitaciones no se pudieron enviar."
                    : "Invitaciones enviadas correctamente.",
            enviados,
            fallidos,
            omitidos,
            sinCorreo,
            yaProcesado
        });
    } catch (error) {
        console.error("ERROR ENVIANDO INVITACIONES DE REUNIÓN:", error);
        return res.status(500).json({
            ok: false,
            mensaje: "La reunión quedó guardada, pero no fue posible enviar las invitaciones.",
            error: error.message
        });
    }
});

/* =========================================================
   ACTUALIZAR ASISTENCIA Y ROL DE PARTICIPANTE
   ========================================================= */

app.put(
    "/api/reuniones/:id/participantes/:usuarioId",
    async (req, res) => {

        let connection;

        try {

            const reunionId =
                Number(
                    req.params.id
                );

            const usuarioId =
                Number(
                    req.params.usuarioId
                );


            /* =====================================================
               VALIDAR IDS
               ===================================================== */

            if (!reunionId) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje:
                            "ID de reunión no válido."
                    });

            }


            if (!usuarioId) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje:
                            "ID de usuario no válido."
                    });

            }


            /* =====================================================
               VALIDAR ACCESO
               ===================================================== */

            if (
                !await validarAccesoReunion(
                    req,
                    res,
                    reunionId
                )
            ) {

                return;

            }


            /* =====================================================
               LEER DATOS
               ===================================================== */

            const asistio =
                req.body.asistio === true ||
                req.body.asistio === 1 ||
                req.body.asistio === "1"
                    ? 1
                    : 0;


            let rol =
                req.body.rol;


            if (
                rol === undefined ||
                rol === null
            ) {

                rol = null;

            }
            else {

                rol =
                    String(
                        rol
                    ).trim();

                if (!rol) {

                    rol = null;

                }

            }


            /* =====================================================
               VALIDAR ROL
               ===================================================== */

            const rolesPermitidos = [

                "Moderador",

                "Secretario",

                "Participante",

                "Presentador",

                "Invitado"

            ];


            if (
                rol !== null &&
                !rolesPermitidos.includes(
                    rol
                )
            ) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "El rol seleccionado no es válido."

                    });

            }


            /* =====================================================
               CONEXIÓN
               ===================================================== */

            connection =
                await db.getConnection();


            /* =====================================================
               VERIFICAR PARTICIPANTE
               ===================================================== */

            const [
                participantes
            ] =
                await connection.execute(
                    `
                    SELECT
                        ReunionParticipanteId

                    FROM reunion_participantes

                    WHERE
                        ReunionId = ?
                        AND UsuarioId = ?

                    LIMIT 1
                    `,
                    [
                        reunionId,
                        usuarioId
                    ]
                );


            if (
                participantes.length === 0
            ) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "El usuario no pertenece a esta reunión."

                    });

            }


            /* =====================================================
               ACTUALIZAR
               ===================================================== */

            await connection.execute(
                `
                UPDATE reunion_participantes

                SET
                    Asistio = ?,
                    Rol = ?,
                    FechaActualizacion = NOW()

                WHERE
                    ReunionId = ?
                    AND UsuarioId = ?
                `,
                [
                    asistio,
                    rol,
                    reunionId,
                    usuarioId
                ]
            );


            /* =====================================================
               RESPUESTA
               ===================================================== */

            return res.json({

                ok: true,

                mensaje:
                    "Participante actualizado correctamente.",

                participante: {

                    UsuarioId:
                        usuarioId,

                    Asistio:
                        asistio,

                    Rol:
                        rol

                }

            });

        }
        catch (error) {

            console.error(
                "ERROR AL ACTUALIZAR PARTICIPANTE:",
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible actualizar el participante.",

                    error:
                        error.message

                });

        }
        finally {

            if (connection) {

                connection.release();

            }

        }

    }
);


/* =========================================================
   ENVIAR REPORTE PDF DE REUNIÓN POR CORREO
   ---------------------------------------------------------
   Recibe el mismo HTML utilizado por Exportar PDF, lo
   convierte a PDF mediante Chromium y lo envía a todos
   los participantes registrados en MySQL.
   ========================================================= */

/* =========================================================
   ENVIAR REPORTE PDF DE REUNIÓN POR CORREO
   ========================================================= */

app.post(
    "/api/reuniones/:id/enviar-reporte",
    async (
        req,
        res
    ) => {

        let browser =
            null;

        let fase = "validar la solicitud";


        try {

            const reunionId =
                Number(
                    req.params.id
                );


            const html =
                typeof req.body.html === "string"
                    ? req.body.html
                    : "";


            if (
                !reunionId
            ) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de reunión no válido."

                    });

            }


            if (
                !html.trim()
            ) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "No se recibió el contenido del reporte PDF."

                    });

            }


            if (
                !await validarAccesoReunion(
                    req,
                    res,
                    reunionId
                )
            ) {

                return;

            }


            /*
             * =================================================
             * OBTENER REUNIÓN
             * =================================================
             */

            const [
                reuniones
            ] =
                await db.execute(
                    `
                    SELECT
                        ReunionId,
                        Titulo,
                        FechaInicio,
                        Estado
                    FROM reuniones
                    WHERE ReunionId = ?
                    LIMIT 1
                    `,
                    [
                        reunionId
                    ]
                );


            if (
                reuniones.length === 0
            ) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "Reunión no encontrada."

                    });

            }


            const reunion =
                reuniones[0];


            if (
                reunion.Estado !==
                "Finalizada"
            ) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "El reporte solo puede enviarse cuando la reunión está finalizada."

                    });

            }


            /*
             * =================================================
             * OBTENER PARTICIPANTES
             * =================================================
             */

            const [
                participantes
            ] =
                await db.execute(
                    `
                    SELECT DISTINCT
                        u.correo_electronico
                    FROM reunion_participantes rp
                    INNER JOIN usuarios u
                        ON u.id =
                           rp.UsuarioId
                    WHERE
                        rp.ReunionId = ?
                        AND u.correo_electronico IS NOT NULL
                        AND TRIM(
                            u.correo_electronico
                        ) <> ''
                    ORDER BY
                        u.correo_electronico
                    `,
                    [
                        reunionId
                    ]
                );


            const destinatarios =
                participantes
                    .map(
                        item =>
                            String(
                                item.correo_electronico
                            ).trim()
                    )
                    .filter(
                        Boolean
                    );


            if (
                destinatarios.length === 0
            ) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "La reunión no tiene participantes con correo electrónico registrado."

                    });

            }


            /*
             * =================================================
             * GENERAR PDF
             * =================================================
             */

            fase = "iniciar Chrome para generar el PDF";

            const navegadoresDisponibles = buscarNavegadoresParaPDF();

            if (navegadoresDisponibles.length === 0) {
                throw new Error(
                    "No se encontró Chrome ni Edge en el servidor. Instala uno de esos navegadores o configura PUPPETEER_EXECUTABLE_PATH en el entorno del servidor."
                );
            }

            let errorInicioNavegador = null;
            for (const executablePath of navegadoresDisponibles) {
                try {
                    browser = await puppeteer.launch({

                        executablePath,

                        headless:
                            true,

                        args: [

                            "--no-sandbox",

                            "--disable-setuid-sandbox"

                        ]

                    });
                    break;
                } catch (error) {
                    errorInicioNavegador = error;
                    console.error(`No se pudo iniciar el navegador PDF ${executablePath}:`, error.message);
                }
            }

            if (!browser) {
                throw new Error(
                    `Chrome y Edge están instalados, pero no se pudo iniciar ninguno. ${errorInicioNavegador?.message || ""}`.trim()
                );
            }


            const page =
                await browser.newPage();

            fase = "preparar el contenido del reporte";

            await page.setContent(
                html,
                {

                    waitUntil:
                        "networkidle0"

                }
            );


            await page.emulateMediaType(
                "print"
            );

            fase = "convertir el reporte a PDF";

            const pdf =
                await page.pdf({

                    format:
                        "Letter",

                    printBackground:
                        true,

                    preferCSSPageSize:
                        true

                });


            /*
             * =================================================
             * CONFIGURAR CORREO
             * =================================================
             */

            fase = "configurar el correo del servidor";

            const transporter =
                crearTransportadorCorreo();


            const from =
                String(
                    process.env.SMTP_FROM ||
                    process.env.SMTP_USER
                ).trim();


            const titulo =
                String(
                    reunion.Titulo ||
                    "Reunión Flow"
                ).trim();


            const filename =
                `${nombreArchivoSeguro(
                    titulo
                )}.pdf`;


            /*
             * =================================================
             * ENVIAR INDIVIDUALMENTE
             * =================================================
             *
             * Esto es importante.
             *
             * Si mandamos:
             *
             * to: "a@x.com,b@y.com,c@z.com"
             *
             * no podemos determinar fácilmente cuál
             * destinatario fue rechazado.
             *
             * Al enviar uno por uno podemos regresar
             * exactamente los que fallaron.
             */

            const resultados =
                await Promise.all(

                    destinatarios.map(
                        async correo => {

                            try {

                                await transporter.sendMail({

                                    from,

                                    to:
                                        correo,

                                    subject:
                                        `Reporte de reunión: ${titulo}`,

                                    text:
                                        `Se adjunta el reporte PDF de la reunión ${titulo}.\n\n` +
                                        `Este mensaje fue generado automáticamente por FLOW.`,

                                    attachments: [

                                        {

                                            filename,

                                            content:
                                                pdf,

                                            contentType:
                                                "application/pdf"

                                        }

                                    ]

                                });


                                return {

                                    correo,

                                    enviado:
                                        true

                                };

                            }
                            catch (error) {

                                console.error(
                                    `ERROR ENVIANDO A ${correo}:`,
                                    error
                                );


                                return {

                                    correo,

                                    enviado:
                                        false,

                                    error:
                                        error.message

                                };

                            }

                        }
                    )

                );


            const fallidos =
                resultados
                    .filter(
                        resultado =>
                            !resultado.enviado
                    )
                    .map(
                        resultado =>
                            resultado.correo
                    );


            const enviados =
                resultados
                    .filter(
                        resultado =>
                            resultado.enviado
                    )
                    .map(
                        resultado =>
                            resultado.correo
                    );


            /*
             * Guardar una copia de la minuta cuando al menos un
             * participante recibió el correo. Una minuta por reunión;
             * los reenvíos actualizan el PDF existente.
             */
            if (enviados.length > 0) {
                fase = "guardar la minuta en el historial";
                await db.execute(
                    `
                    INSERT INTO reunion_minutas
                        (ReunionId, Titulo, FechaReunion, NombreArchivo, MimeType, Contenido, FechaEnvio)
                    VALUES (?, ?, ?, ?, 'application/pdf', ?, CURRENT_TIMESTAMP)
                    ON DUPLICATE KEY UPDATE
                        Titulo = VALUES(Titulo),
                        FechaReunion = VALUES(FechaReunion),
                        NombreArchivo = VALUES(NombreArchivo),
                        MimeType = VALUES(MimeType),
                        Contenido = VALUES(Contenido),
                        FechaEnvio = CURRENT_TIMESTAMP
                    `,
                    [reunionId, titulo, reunion.FechaInicio || null, filename, pdf]
                );
            }


            /*
             * =================================================
             * RESPUESTA
             * =================================================
             */

            return res.json({

                ok:
                    true,

                mensaje:
                    fallidos.length === 0
                        ? "Envío realizado correctamente."
                        : "La minuta se envió parcialmente.",

                enviados,

                fallidos,

                total:
                    destinatarios.length

            });

        }
        catch (error) {

            console.error(
                "ERROR ENVIANDO REPORTE DE REUNIÓN:",
                error
            );


            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        `No fue posible ${fase}.`,

                    fase,

                    error:
                        error.message

                });

        }
        finally {

            if (
                browser
            ) {

                try {

                    await browser.close();

                }
                catch (error) {

                    console.error(
                        "ERROR CERRANDO CHROMIUM:",
                        error
                    );

                }

            }

        }

    }
);


/* =========================================================
   HISTORIAL DE MINUTAS PDF
   ========================================================= */

app.get("/api/minutas", async (req, res) => {
    try {
        const usuario = await obtenerUsuarioSolicitante(req);
        if (!usuario) {
            return res.status(401).json({ ok: false, mensaje: "No fue posible identificar al usuario." });
        }

        const alcance = filtroAlcanceReuniones(usuario);
        const [filas] = await db.execute(
            `
            SELECT
                m.ReunionId,
                m.Titulo,
                DATE_FORMAT(COALESCE(m.FechaReunion, r.FechaInicio), '%Y-%m-%d %H:%i:%s') AS FechaReunion,
                DATE_FORMAT(m.FechaEnvio, '%Y-%m-%d %H:%i:%s') AS FechaEnvio,
                m.NombreArchivo
            FROM reunion_minutas m
            INNER JOIN reuniones r ON r.ReunionId = m.ReunionId
            WHERE 1 = 1 ${alcance.sql}
            ORDER BY COALESCE(m.FechaReunion, r.FechaInicio) DESC, m.FechaEnvio DESC
            `,
            alcance.parametros
        );
        return res.json({ ok: true, minutas: filas });
    } catch (error) {
        console.error("ERROR LISTANDO MINUTAS:", error);
        return res.status(500).json({ ok: false, mensaje: "No fue posible cargar el historial de minutas." });
    }
});

app.get("/api/minutas/:id/pdf", async (req, res) => {
    try {
        const reunionId = Number(req.params.id);
        if (!reunionId) return res.status(400).json({ ok: false, mensaje: "ID de reunión no válido." });
        if (!await validarAccesoReunion(req, res, reunionId)) return;

        const [filas] = await db.execute(
            "SELECT NombreArchivo, Contenido FROM reunion_minutas WHERE ReunionId = ? LIMIT 1",
            [reunionId]
        );
        if (!filas.length) return res.status(404).json({ ok: false, mensaje: "No se encontró la minuta de esta reunión." });

        const nombre = String(filas[0].NombreArchivo || `minuta-${reunionId}.pdf`).replace(/[\r\n\"\\]/g, "_");
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `inline; filename="${nombre}"`);
        return res.send(filas[0].Contenido);
    } catch (error) {
        console.error("ERROR CARGANDO MINUTA:", error);
        return res.status(500).json({ ok: false, mensaje: "No fue posible abrir la minuta." });
    }
});


/* =========================================================
   ELIMINAR REUNIÓN
   ---------------------------------------------------------
   Borra la reunión y todo lo que depende de ella
   (compromisos migrados, participantes y secciones)
   dentro de una sola transacción. Si la reunión había
   heredado pendientes de otra (PendientesOrigenId), esa
   reunión origen se desatasca (PendientesConsumidos = 0)
   para que no pierda sus pendientes para siempre.
   ========================================================= */

app.delete(
    "/api/reuniones/:id",
    async (req, res) => {

        let connection;

        try {

            const reunionId =
                Number(
                    req.params.id
                );


            if (!reunionId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de reunión no válido."

                    });

            }


            if (
                !await validarAccesoReunion(
                    req,
                    res,
                    reunionId
                )
            ) {

                return;

            }


            connection =
                await db.getConnection();

            await connection.beginTransaction();


            /*
             * Si esta reunión había heredado pendientes de otra
             * (PendientesOrigenId), al borrarla esa copia
             * desaparece con ella. Hay que "desatascar" la
             * reunión origen (PendientesConsumidos = 0) para que
             * sus pendientes vuelvan a estar disponibles la
             * próxima vez que se inicie una reunión — si no,
             * quedan huérfanos para siempre.
             */

            const [origenRows] =
                await connection.execute(
                    `
                    SELECT PendientesOrigenId
                    FROM reuniones
                    WHERE ReunionId = ?
                    `,
                    [
                        reunionId
                    ]
                );

            const pendientesOrigenId =
                origenRows.length > 0
                    ? origenRows[0].PendientesOrigenId
                    : null;


            /*
             * Los compromisos heredados (compromisoOrigenId) se
             * mudaron a esta reunión con su mismo CompromisoId al
             * finalizarla (ver resincronizarCompromisos): en vez
             * de borrarlos con ella, regresan a la reunión de
             * origen, que es de donde se volverán a heredar.
             */

            if (pendientesOrigenId) {

                const [seccionCompromisosRows] =
                    await connection.execute(
                        `
                        SELECT Seccion, Contenido
                        FROM reunion_secciones
                        WHERE
                            ReunionId = ?
                            AND Seccion = 'compromisos'
                        `,
                        [
                            reunionId
                        ]
                    );


                let compromisosSeccion =
                    [];

                try {

                    compromisosSeccion =
                        contenidoDeSeccion(
                            seccionCompromisosRows,
                            "compromisos",
                            []
                        );

                }
                catch (error) {

                    console.error(
                        "ERROR PARSEANDO COMPROMISOS AL ELIMINAR REUNIÓN:",
                        error
                    );

                }


                const heredadosIds =
                    (
                        Array.isArray(compromisosSeccion)
                            ? compromisosSeccion
                            : []
                    )
                        .map(
                            (compromiso) =>
                                Number(compromiso.compromisoOrigenId)
                        )
                        .filter(Boolean);


                if (heredadosIds.length > 0) {

                    await connection.query(
                        `
                        UPDATE compromisos c
                        INNER JOIN reuniones rOrigen
                            ON rOrigen.ReunionId = ?
                        SET c.ReunionId = rOrigen.ReunionId
                        WHERE
                            c.ReunionId = ?
                            AND c.CompromisoId IN (?)
                        `,
                        [
                            pendientesOrigenId,
                            reunionId,
                            heredadosIds
                        ]
                    );

                }

            }


            await connection.execute(
                `
                DELETE FROM compromisos
                WHERE ReunionId = ?
                `,
                [
                    reunionId
                ]
            );

            await connection.execute(
                `
                DELETE FROM reunion_participantes
                WHERE ReunionId = ?
                `,
                [
                    reunionId
                ]
            );

            await connection.execute(
                `
                DELETE FROM reunion_secciones
                WHERE ReunionId = ?
                `,
                [
                    reunionId
                ]
            );

            await connection.execute(
                `
                DELETE FROM reunion_enlace_archivos
                WHERE reunion_id = ?
                `,
                [
                    reunionId
                ]
            );

            const [resultado] =
                await connection.execute(
                    `
                    DELETE FROM reuniones
                    WHERE ReunionId = ?
                    `,
                    [
                        reunionId
                    ]
                );


            if (
                resultado.affectedRows === 0
            ) {

                await connection.rollback();

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "No se encontró la reunión."

                    });

            }


            if (pendientesOrigenId) {

                await connection.execute(
                    `
                    UPDATE reuniones
                    SET PendientesConsumidos = 0
                    WHERE ReunionId = ?
                    `,
                    [
                        pendientesOrigenId
                    ]
                );

            }


            await connection.commit();


            return res.json({

                ok: true,

                mensaje:
                    "Reunión eliminada correctamente.",

                pendientesRestaurados:
                    Boolean(pendientesOrigenId)

            });


        }
        catch (error) {

            if (connection) {

                await connection.rollback();

            }


            console.error(
                "ERROR AL ELIMINAR REUNIÓN:"
            );

            console.error(
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible eliminar la reunión.",

                    error:
                        error.message

                });

        }
        finally {

            if (connection) {

                connection.release();

            }

        }

    }
);


/* =========================================================
   CÁLCULO DE VALOR PRESENTE NETO (VPN)
   ---------------------------------------------------------
   Misma fórmula que usaba el formato Excel de VPN que antes
   se subía como archivo adjunto (ver
   js/utils/calcularVPN.js para la versión del frontend, que
   se usa para mostrar el resultado en vivo mientras se
   captura). Se vuelve a calcular aquí para no depender de
   lo que mande el cliente.
   ========================================================= */

function aNumeroVPN(
    valor
) {

    const numero =
        Number(
            valor
        );

    return Number.isFinite(numero)
        ? numero
        : 0;

}


function sumarMontosVPN(
    filas
) {

    return (
        Array.isArray(filas)
            ? filas
            : []
    ).reduce(
        (total, fila) =>
            total +
            aNumeroVPN(
                fila?.total
            ),
        0
    );

}


function calcularVPN({
    tasaDescuentoAnual,
    mesesProyeccion,
    capitalHumano,
    inversiones,
    costos,
    beneficios
}) {

    const capitalHumanoTotal =
        (
            Array.isArray(capitalHumano)
                ? capitalHumano
                : []
        ).reduce(
            (total, fila) =>
                total +
                (
                    aNumeroVPN(fila?.horas) *
                    aNumeroVPN(fila?.salarioDiario)
                ) / 8,
            0
        );

    const inversionesTotal =
        sumarMontosVPN(
            inversiones
        );

    const costosTotal =
        sumarMontosVPN(
            costos
        );

    const beneficiosTotal =
        sumarMontosVPN(
            beneficios
        );

    const flujoNetoMensual =
        beneficiosTotal -
        costosTotal;

    const inversionTotal =
        capitalHumanoTotal +
        inversionesTotal;

    const meses =
        aNumeroVPN(mesesProyeccion) ||
        36;

    const tasaMensual =
        aNumeroVPN(tasaDescuentoAnual) /
        100 /
        12;

    let valorPresenteFlujos =
        0;

    for (
        let mes = 1;
        mes <= meses;
        mes++
    ) {

        valorPresenteFlujos +=
            flujoNetoMensual /
            Math.pow(
                1 + tasaMensual,
                mes
            );

    }

    const resultadoVPN =
        valorPresenteFlujos -
        inversionTotal;

    return {

        capitalHumanoTotal,
        inversionesTotal,
        costosTotal,
        beneficiosTotal,
        flujoNetoMensual,
        inversionTotal,
        resultadoVPN

    };

}


/* =========================================================
   REGISTRAR INNOVACIÓN
   ========================================================= */

app.post(
    "/api/innovaciones",
    uploadInnovacion.fields([
        {
            name: "evidenciaArchivo",
            maxCount: 1
        },
        {
            name: "evidenciaImagenes",
            maxCount: 10
        }
    ]),
    async (req, res) => {

        let connection;

        try {

            const campos =
                req.body;

            const archivos =
                req.files ||
                {};


            const imagenInvalida =
                (archivos.evidenciaImagenes || []).find(
                    (archivo) =>
                        !TIPOS_IMAGEN_PERMITIDOS.includes(
                            detectarTipoArchivo(
                                archivo.buffer
                            )
                        )
                );

            if (imagenInvalida) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            `La imagen "${imagenInvalida.originalname}" no es un JPG, PNG o WebP válido.`

                    });

            }


            const evidenciaArchivo =
                archivos.evidenciaArchivo &&
                archivos.evidenciaArchivo[0];

            const tipoEvidenciaArchivo =
                evidenciaArchivo
                    ? detectarTipoEvidenciaArchivo(
                        evidenciaArchivo
                    )
                    : null;

            if (
                evidenciaArchivo &&
                !tipoEvidenciaArchivo
            ) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            `El archivo "${evidenciaArchivo.originalname}" no es un PDF, Word o Excel válido.`

                    });

            }


            /* =============================================
               VALIDACIÓN
               ============================================= */

            const camposObligatorios = {

                areaId:
                    campos.areaId,

                responsableNombre:
                    campos.responsableNombre,

                nombre:
                    campos.nombre,

                actividad:
                    campos.actividad,

                servicio:
                    campos.servicio,

                problematica:
                    campos.problematica,

                objetivo:
                    campos.objetivo,

                estrategia:
                    campos.estrategia,

                debilidad:
                    campos.debilidad,

                accion1:
                    campos.accion1,

                accion2:
                    campos.accion2,

                accion3:
                    campos.accion3,

                justificacion:
                    campos.justificacion

            };

            const faltante =
                Object.entries(
                    camposObligatorios
                ).find(
                    ([, valor]) =>
                        !valor ||
                        !String(valor).trim()
                );

            if (faltante) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "Todos los campos obligatorios deben completarse."

                    });

            }


            /*
             * Acciones 6 a 10 (opcionales): llegan como un arreglo
             * JSON en `accionesExtra` y se guardan en la columna
             * acciones_extra (ver
             * js/server/sql/innovaciones_acciones_extra.sql).
             */
            let accionesExtra;

            try {

                accionesExtra =
                    JSON.parse(
                        campos.accionesExtra ||
                        "[]"
                    );

            }
            catch (error) {

                accionesExtra =
                    null;

            }

            if (!Array.isArray(accionesExtra)) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "Las acciones adicionales no son válidas."

                    });

            }

            accionesExtra =
                accionesExtra
                    .map(
                        (accion) =>
                            String(accion ?? "").trim()
                    )
                    .filter(Boolean);

            if (accionesExtra.length > MAX_ACCIONES_EXTRA_INNOVACION) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            `Se pueden capturar como máximo ${5 + MAX_ACCIONES_EXTRA_INNOVACION} acciones.`

                    });

            }


            let vpnDatos;

            try {

                vpnDatos =
                    JSON.parse(
                        campos.vpnDatos ||
                        "null"
                    );

            }
            catch (error) {

                vpnDatos =
                    null;

            }

            if (
                !vpnDatos ||
                !String(
                    vpnDatos.tasaDescuentoAnual ??
                    ""
                ).trim()
            ) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "Debe capturar la tasa de descuento del VPN."

                    });

            }


            /* =============================================
               INSERTAR INNOVACIÓN + ARCHIVOS (BLOB)
               ============================================= */

            connection =
                await db.getConnection();

            await connection.beginTransaction();

            const [resultado] =
                await connection.execute(
                    `
                    INSERT INTO innovaciones
                    (
                        usuario_id,
                        area_id,
                        area_nombre,
                        responsable_nombre,
                        responsable_apellido,
                        nombre_innovacion,
                        actividad_impacta,
                        servicio_relacionado,
                        problematica,
                        objetivo,
                        estrategia,
                        debilidad,
                        accion_1,
                        accion_2,
                        accion_3,
                        accion_4,
                        accion_5,
                        justificacion_valuacion
                        ${accionesExtra.length > 0 ? ", acciones_extra" : ""}
                    )
                    VALUES
                    (
                        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                        ${accionesExtra.length > 0 ? ", ?" : ""}
                    )
                    `,
                    [
                        campos.usuarioId || null,
                        campos.areaId,
                        campos.areaNombre || null,
                        campos.responsableNombre.trim(),
                        (campos.responsableApellido || "").trim(),
                        campos.nombre.trim(),
                        campos.actividad.trim(),
                        campos.servicio.trim(),
                        campos.problematica.trim(),
                        campos.objetivo.trim(),
                        campos.estrategia.trim(),
                        campos.debilidad.trim(),
                        campos.accion1.trim(),
                        campos.accion2.trim(),
                        campos.accion3.trim(),
                        campos.accion4 ? campos.accion4.trim() : null,
                        campos.accion5 ? campos.accion5.trim() : null,
                        campos.justificacion.trim(),
                        ...(
                            accionesExtra.length > 0
                                ? [JSON.stringify(accionesExtra)]
                                : []
                        )
                    ]
                );

            const innovacionId =
                resultado.insertId;


            /* =============================================
               GUARDAR VPN (RECALCULADO EN EL SERVIDOR)
               ============================================= */

            const resultadoVpn =
                calcularVPN(
                    vpnDatos
                );

            await connection.execute(
                `
                INSERT INTO innovacion_vpn
                (
                    innovacion_id,
                    tasa_descuento_anual,
                    meses_proyeccion,
                    capital_humano,
                    inversiones,
                    costos,
                    beneficios,
                    capital_humano_total,
                    inversiones_total,
                    costos_total,
                    beneficios_total,
                    flujo_neto_mensual,
                    inversion_total,
                    resultado_vpn
                )
                VALUES
                (
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                )
                `,
                [
                    innovacionId,
                    aNumeroVPN(vpnDatos.tasaDescuentoAnual),
                    aNumeroVPN(vpnDatos.mesesProyeccion) || 36,
                    JSON.stringify(vpnDatos.capitalHumano || []),
                    JSON.stringify(vpnDatos.inversiones || []),
                    JSON.stringify(vpnDatos.costos || []),
                    JSON.stringify(vpnDatos.beneficios || []),
                    resultadoVpn.capitalHumanoTotal,
                    resultadoVpn.inversionesTotal,
                    resultadoVpn.costosTotal,
                    resultadoVpn.beneficiosTotal,
                    resultadoVpn.flujoNetoMensual,
                    resultadoVpn.inversionTotal,
                    resultadoVpn.resultadoVPN
                ]
            );


            const archivosAGuardar = [

                ...(
                    archivos.evidenciaArchivo &&
                    archivos.evidenciaArchivo[0]
                        ? [{

                            tipo:
                                "evidencia_archivo",

                            archivo:
                                archivos.evidenciaArchivo[0]

                        }]
                        : []
                ),

                ...(archivos.evidenciaImagenes || []).map(
                    (archivo) => ({

                        tipo:
                            "evidencia_imagen",

                        archivo:
                            archivo

                    })
                )

            ];

            for (const {
                tipo,
                archivo
            } of archivosAGuardar) {

                await connection.execute(
                    `
                    INSERT INTO innovacion_archivos
                    (
                        innovacion_id,
                        tipo,
                        nombre_original,
                        tipo_mime,
                        contenido
                    )
                    VALUES
                    (
                        ?, ?, ?, ?, ?
                    )
                    `,
                    [
                        innovacionId,
                        tipo,
                        archivo.originalname,
                        tipo === "evidencia_imagen"
                            ? detectarTipoArchivo(archivo.buffer)
                            : tipoEvidenciaArchivo,
                        archivo.buffer
                    ]
                );

            }


            await connection.commit();


/* =============================================
   NOTIFICACIONES POR CORREO
   ============================================= */

await notificarNuevaInnovacion(
    campos.usuarioId,
    campos.nombre.trim()
);


/* =============================================
   RESPUESTA
   ============================================= */

return res
    .status(201)
    .json({

        ok: true,

        mensaje:
            "Innovación registrada correctamente.",

        innovacion: {

            id:
                innovacionId

        }

    });


        }
        catch (error) {

            if (connection) {

                await connection.rollback();

            }


            console.error(
                "ERROR AL REGISTRAR INNOVACIÓN:"
            );

            console.error(
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        error?.code === "ER_BAD_FIELD_ERROR" &&
                        String(error.message).includes("acciones_extra")
                            ? "La base de datos aún no permite más de 5 acciones. Ejecuta js/server/sql/innovaciones_acciones_extra.sql."
                            : "Error interno al registrar la innovación.",

                    error:
                        error.message

                });

        }
        finally {

            if (connection) {

                connection.release();

            }

        }

    }
);


/* =========================================================
   LISTAR INNOVACIONES (TARJETAS)
   ---------------------------------------------------------
   Abierto a cualquier usuario autenticado, igual que el
   formulario de captura. Trae los archivos de cada innovación
   ya agrupados, para que la tarjeta pueda mostrar sus enlaces
   de descarga sin una petición extra por innovación.
   ========================================================= */

app.get(
    "/api/innovaciones",
    async (req, res) => {

        try {

            const [innovaciones] =
                await db.execute(
                    `
                    SELECT
                        id,
                        area_nombre,
                        responsable_nombre,
                        responsable_apellido,
                        nombre_innovacion,
                        fecha_creacion,
                        aprobada
                    FROM innovaciones
                    ORDER BY fecha_creacion DESC
                    `
                );

            const [archivos] =
                await db.execute(
                    `
                    SELECT
                        id,
                        innovacion_id,
                        tipo,
                        nombre_original,
                        tipo_mime
                    FROM innovacion_archivos
                    ORDER BY id ASC
                    `
                );

            const archivosPorInnovacion =
                new Map();

            for (const archivo of archivos) {

                if (!archivosPorInnovacion.has(archivo.innovacion_id)) {

                    archivosPorInnovacion.set(
                        archivo.innovacion_id,
                        []
                    );

                }

                archivosPorInnovacion.get(archivo.innovacion_id).push({

                    id:
                        archivo.id,

                    tipo:
                        archivo.tipo,

                    nombreOriginal:
                        archivo.nombre_original,

                    tipoMime:
                        archivo.tipo_mime

                });

            }

            const resultado =
                innovaciones.map(
                    (innovacion) => ({

                        id:
                            innovacion.id,

                        areaNombre:
                            innovacion.area_nombre,

                        responsableNombre:
                            `${innovacion.responsable_nombre} ${innovacion.responsable_apellido}`.trim(),

                        nombreInnovacion:
                            innovacion.nombre_innovacion,

                        fechaCreacion:
                            innovacion.fecha_creacion,

                        aprobada:
                            Boolean(innovacion.aprobada),

                        archivos:
                            archivosPorInnovacion.get(innovacion.id) ||
                            []

                    })
                );

            return res.json({

                ok: true,

                innovaciones:
                    resultado

            });

        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER INNOVACIONES:",
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible obtener las innovaciones.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   ESTADO DE LA INNOVACIÓN DEL MES (POR ÁREA)
   ---------------------------------------------------------
   Cada área debe subir una innovación al mes. El % que se ve
   en el perfil de los operadores y la revisión del líder se
   calculan aquí mismo, según el área del usuario que pregunta:
   0%  -> no hay ninguna innovación de esta área este mes
   95% -> ya se subió, falta el visto bueno del líder
   100% -> el líder ya dio el visto bueno
   No se guarda el % en ningún lado: se recalcula cada vez, así
   que al cambiar de mes vuelve a 0% sin necesidad de ningún
   proceso aparte.
   ---------------------------------------------------------
   IMPORTANTE: esta ruta debe registrarse ANTES de
   "/api/innovaciones/:id" (más abajo) — Express prueba las
   rutas en el orden en que se registran, así que si quedara
   después, "estado-mes" se interpretaría como el :id de esa
   ruta y nunca llegaría aquí.
   ========================================================= */

app.get(
    "/api/innovaciones/estado-mes",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!usuarioSolicitante) {

                return res
                    .status(401)
                    .json({

                        ok: false,

                        mensaje:
                            "No fue posible identificar al usuario."

                    });

            }


            const [rows] =
                await db.execute(
                    `
                    SELECT
                        id,
                        aprobada
                    FROM innovaciones
                    WHERE
                        area_nombre = ?
                        AND YEAR(fecha_creacion) = YEAR(CURDATE())
                        AND MONTH(fecha_creacion) = MONTH(CURDATE())
                    ORDER BY fecha_creacion DESC
                    LIMIT 1
                    `,
                    [
                        usuarioSolicitante.area
                    ]
                );

            if (rows.length === 0) {

                return res.json({

                    ok: true,

                    area:
                        usuarioSolicitante.area,

                    estado: 0,

                    innovacionId: null

                });

            }

            const innovacionDelMes =
                rows[0];

            return res.json({

                ok: true,

                area:
                    usuarioSolicitante.area,

                estado:
                    innovacionDelMes.aprobada ? 100 : 95,

                innovacionId:
                    innovacionDelMes.id

            });

        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER EL ESTADO DE LA INNOVACIÓN DEL MES:",
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible obtener el estado de la innovación del mes.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   DETALLE DE UNA INNOVACIÓN
   ---------------------------------------------------------
   Trae todos los campos capturados en el formulario, los
   totales del VPN (sin el desglose fila por fila) y la lista
   de archivos adjuntos, para el visor de detalle.
   ========================================================= */

/*
 * Acciones 6 a 10 de una innovación (columna acciones_extra,
 * JSON). Si la columna todavía no existe (falta la migración) o
 * viene vacía, no hay acciones extra.
 */
const MAX_ACCIONES_EXTRA_INNOVACION =
    5;


function parsearAccionesExtra(
    valor
) {

    if (!valor) {

        return [];

    }

    try {

        const acciones =
            typeof valor === "string"
                ? JSON.parse(valor)
                : valor;

        return Array.isArray(acciones)
            ? acciones.map((accion) => String(accion ?? "").trim()).filter(Boolean)
            : [];

    }
    catch (error) {

        return [];

    }

}


app.get(
    "/api/innovaciones/:id",
    async (req, res) => {

        try {

            const innovacionId =
                Number(
                    req.params.id
                );

            if (!innovacionId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de innovación no válido."

                    });

            }


            const [innovaciones] =
                await db.execute(
                    `
                    SELECT *
                    FROM innovaciones
                    WHERE id = ?
                    LIMIT 1
                    `,
                    [
                        innovacionId
                    ]
                );

            if (innovaciones.length === 0) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "Innovación no encontrada."

                    });

            }

            const innovacion =
                innovaciones[0];


            const [vpnFilas] =
                await db.execute(
                    `
                    SELECT
                        tasa_descuento_anual,
                        meses_proyeccion,
                        capital_humano_total,
                        inversiones_total,
                        costos_total,
                        beneficios_total,
                        flujo_neto_mensual,
                        inversion_total,
                        resultado_vpn
                    FROM innovacion_vpn
                    WHERE innovacion_id = ?
                    LIMIT 1
                    `,
                    [
                        innovacionId
                    ]
                );


            const [archivos] =
                await db.execute(
                    `
                    SELECT
                        id,
                        tipo,
                        nombre_original,
                        tipo_mime
                    FROM innovacion_archivos
                    WHERE innovacion_id = ?
                    ORDER BY id ASC
                    `,
                    [
                        innovacionId
                    ]
                );


            return res.json({

                ok: true,

                innovacion: {

                    id:
                        innovacion.id,

                    areaNombre:
                        innovacion.area_nombre,

                    responsableNombre:
                        `${innovacion.responsable_nombre} ${innovacion.responsable_apellido}`.trim(),

                    nombreInnovacion:
                        innovacion.nombre_innovacion,

                    actividadImpacta:
                        innovacion.actividad_impacta,

                    servicioRelacionado:
                        innovacion.servicio_relacionado,

                    problematica:
                        innovacion.problematica,

                    objetivo:
                        innovacion.objetivo,

                    estrategia:
                        innovacion.estrategia,

                    debilidad:
                        innovacion.debilidad,

                    acciones:
                        [
                            innovacion.accion_1,
                            innovacion.accion_2,
                            innovacion.accion_3,
                            innovacion.accion_4,
                            innovacion.accion_5,
                            ...parsearAccionesExtra(
                                innovacion.acciones_extra
                            )
                        ].filter(Boolean),

                    justificacionValuacion:
                        innovacion.justificacion_valuacion,

                    fechaCreacion:
                        innovacion.fecha_creacion,

                    aprobada:
                        Boolean(innovacion.aprobada),

                    fechaAprobacion:
                        innovacion.fecha_aprobacion,

                    vpn:
                        vpnFilas[0] || null,

                    archivos:
                        archivos.map(
                            (archivo) => ({

                                id:
                                    archivo.id,

                                tipo:
                                    archivo.tipo,

                                nombreOriginal:
                                    archivo.nombre_original,

                                tipoMime:
                                    archivo.tipo_mime

                            })
                        )

                }

            });

        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER DETALLE DE INNOVACIÓN:",
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible obtener el detalle de la innovación.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   DAR VISTO BUENO A UNA INNOVACIÓN (SOLO LÍDER)
   ---------------------------------------------------------
   Solo el líder del área a la que pertenece la innovación
   puede aprobarla.
   ========================================================= */

app.post(
    "/api/innovaciones/:id/aprobar",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!usuarioSolicitante) {

                return res
                    .status(401)
                    .json({

                        ok: false,

                        mensaje:
                            "No fue posible identificar al usuario."

                    });

            }


            if (usuarioSolicitante.rol !== "lider") {

                return respuestaSinPermiso(res);

            }


            const innovacionId =
                Number(
                    req.params.id
                );

            if (!innovacionId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de innovación no válido."

                    });

            }


            const [rows] =
                await db.execute(
                    `
                    SELECT area_nombre
                    FROM innovaciones
                    WHERE id = ?
                    LIMIT 1
                    `,
                    [
                        innovacionId
                    ]
                );

            if (rows.length === 0) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "Innovación no encontrada."

                    });

            }


            if (rows[0].area_nombre !== usuarioSolicitante.area) {

                return respuestaSinPermiso(res);

            }


            await db.execute(
                `
                UPDATE innovaciones
                SET
                    aprobada = 1,
                    fecha_aprobacion = NOW(),
                    aprobada_por = ?
                WHERE id = ?
                `,
                [
                    usuarioSolicitante.id,
                    innovacionId
                ]
            );


            return res.json({

                ok: true,

                mensaje:
                    "Innovación aprobada correctamente."

            });

        }
        catch (error) {

            console.error(
                "ERROR AL APROBAR LA INNOVACIÓN:",
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible aprobar la innovación.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   ELIMINAR INNOVACIÓN (SOLO ADMINISTRADOR)
   ========================================================= */

app.delete(
    "/api/innovaciones/:id",
    async (req, res) => {

        let connection;

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!usuarioSolicitante) {

                return res
                    .status(401)
                    .json({

                        ok: false,

                        mensaje:
                            "No fue posible identificar al usuario."

                    });

            }


            if (!esAdmin(usuarioSolicitante)) {

                return respuestaSinPermiso(res);

            }


            const innovacionId =
                Number(
                    req.params.id
                );

            if (!innovacionId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de innovación no válido."

                    });

            }


            connection =
                await db.getConnection();

            await connection.beginTransaction();

            await connection.execute(
                `DELETE FROM innovacion_archivos WHERE innovacion_id = ?`,
                [
                    innovacionId
                ]
            );

            await connection.execute(
                `DELETE FROM innovacion_vpn WHERE innovacion_id = ?`,
                [
                    innovacionId
                ]
            );

            const [resultado] =
                await connection.execute(
                    `DELETE FROM innovaciones WHERE id = ?`,
                    [
                        innovacionId
                    ]
                );

            if (resultado.affectedRows === 0) {

                await connection.rollback();

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "Innovación no encontrada."

                    });

            }

            await connection.commit();


            return res.json({

                ok: true,

                mensaje:
                    "Innovación eliminada correctamente."

            });

        }
        catch (error) {

            if (connection) {

                await connection.rollback();

            }

            console.error(
                "ERROR AL ELIMINAR LA INNOVACIÓN:",
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible eliminar la innovación.",

                    error:
                        error.message

                });

        }
        finally {

            if (connection) {

                connection.release();

            }

        }

    }
);


/* =========================================================
   OBTENER ARCHIVO DE INNOVACIÓN
   ---------------------------------------------------------
   Sirve el contenido de un archivo (VPN, evidencia o imagen)
   guardado como BLOB en innovacion_archivos.
   ========================================================= */

app.get(
    "/api/innovaciones/archivos/:archivoId",
    async (req, res) => {

        try {

            const archivoId =
                Number(
                    req.params.archivoId
                );

            if (!archivoId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de archivo no válido."

                    });

            }


            const [rows] =
                await db.execute(
                    `
                    SELECT
                        nombre_original,
                        tipo_mime,
                        contenido
                    FROM innovacion_archivos
                    WHERE id = ?
                    LIMIT 1
                    `,
                    [
                        archivoId
                    ]
                );

            if (rows.length === 0) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "Archivo no encontrado."

                    });

            }


            return enviarArchivoGuardado(
                res,
                rows[0]
            );


        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER ARCHIVO DE INNOVACIÓN:"
            );

            console.error(
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible obtener el archivo.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   SUBIR ARCHIVO DE ENLACE (COMPETITIVIDAD)
   ---------------------------------------------------------
   Guarda el archivo como BLOB en reunion_enlace_archivos,
   ligado a la reunión. El metadato (id devuelto aquí) es lo
   que se guarda en el JSON de la sección "enlaces".
   ========================================================= */

app.post(
    "/api/reuniones/:id/enlaces/archivo",
    (req, res) => {

        uploadEnlaceArchivo.single("archivo")(
            req,
            res,
            async (errorSubida) => {

                if (errorSubida) {

                    return res
                        .status(400)
                        .json({

                            ok: false,

                            mensaje:
                                errorSubida.message ||
                                "No fue posible subir el archivo."

                        });

                }


                try {

                    const reunionId =
                        Number(
                            req.params.id
                        );

                    if (!reunionId) {

                        return res
                            .status(400)
                            .json({

                                ok: false,

                                mensaje:
                                    "ID de reunión no válido."

                            });

                    }


                    if (
                        !await validarAccesoReunion(
                            req,
                            res,
                            reunionId
                        )
                    ) {

                        return;

                    }


                    if (!req.file) {

                        return res
                            .status(400)
                            .json({

                                ok: false,

                                mensaje:
                                    "No se recibió ningún archivo."

                            });

                    }


                    const tipoReal =
                        detectarTipoArchivo(
                            req.file.buffer
                        );

                    if (
                        !TIPOS_IMAGEN_PERMITIDOS.includes(tipoReal) &&
                        tipoReal !== "application/pdf"
                    ) {

                        return res
                            .status(400)
                            .json({

                                ok: false,

                                mensaje:
                                    "El archivo no es una imagen JPG, PNG, WebP o un PDF válido."

                            });

                    }


                    const [result] =
                        await db.execute(
                            `
                            INSERT INTO reunion_enlace_archivos
                            (
                                reunion_id,
                                nombre_original,
                                tipo_mime,
                                contenido
                            )
                            VALUES
                            (
                                ?, ?, ?, ?
                            )
                            `,
                            [
                                reunionId,
                                req.file.originalname,
                                tipoReal,
                                req.file.buffer
                            ]
                        );

                    return res.json({

                        ok: true,

                        archivoId:
                            result.insertId,

                        nombreOriginal:
                            req.file.originalname,

                        tipoMime:
                            tipoReal

                    });

                }
                catch (error) {

                    console.error(
                        "ERROR AL SUBIR ARCHIVO DE ENLACE:",
                        error
                    );

                    return res
                        .status(500)
                        .json({

                            ok: false,

                            mensaje:
                                "No fue posible subir el archivo.",

                            error:
                                error.message

                        });

                }

            }
        );

    }
);


/* =========================================================
   OBTENER ARCHIVO DE ENLACE (COMPETITIVIDAD)
   ---------------------------------------------------------
   Sirve el contenido de un archivo (imagen o PDF) guardado
   como BLOB en reunion_enlace_archivos.
   ========================================================= */

app.get(
    "/api/enlaces/archivos/:archivoId",
    async (req, res) => {

        try {

            const archivoId =
                Number(
                    req.params.archivoId
                );

            if (!archivoId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de archivo no válido."

                    });

            }


            const [rows] =
                await db.execute(
                    `
                    SELECT
                        nombre_original,
                        tipo_mime,
                        contenido
                    FROM reunion_enlace_archivos
                    WHERE id = ?
                    LIMIT 1
                    `,
                    [
                        archivoId
                    ]
                );

            if (rows.length === 0) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "Archivo no encontrado."

                    });

            }


            return enviarArchivoGuardado(
                res,
                rows[0]
            );

        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER ARCHIVO DE ENLACE:",
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible obtener el archivo.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   ELIMINAR ARCHIVO DE ENLACE (COMPETITIVIDAD)
   ---------------------------------------------------------
   Borra el BLOB de reunion_enlace_archivos cuando el usuario
   quita el enlace correspondiente desde la sección "enlaces".
   ========================================================= */

app.delete(
    "/api/enlaces/archivos/:archivoId",
    async (req, res) => {

        try {

            const archivoId =
                Number(
                    req.params.archivoId
                );

            if (!archivoId) {

                return res
                    .status(400)
                    .json({

                        ok: false,

                        mensaje:
                            "ID de archivo no válido."

                    });

            }


            const [resultado] =
                await db.execute(
                    `
                    DELETE FROM reunion_enlace_archivos
                    WHERE id = ?
                    `,
                    [
                        archivoId
                    ]
                );

            if (resultado.affectedRows === 0) {

                return res
                    .status(404)
                    .json({

                        ok: false,

                        mensaje:
                            "Archivo no encontrado."

                    });

            }

            return res.json({

                ok: true,

                mensaje:
                    "Archivo eliminado correctamente."

            });

        }
        catch (error) {

            console.error(
                "ERROR AL ELIMINAR ARCHIVO DE ENLACE:",
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible eliminar el archivo.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   VISOR DE ARCHIVOS (ADMINISTRADOR Y LÍDER)
   ---------------------------------------------------------
   Metadatos (sin el BLOB) de los adjuntos subidos durante las
   reuniones (reunion_enlace_archivos), para listarlos y
   descargarlos desde un solo lugar. Las innovaciones tienen su
   propia vista de tarjetas (ver GET /api/innovaciones) y no se
   listan aquí para no duplicarlas. La descarga real sigue
   pasando por el endpoint ya existente
   (/api/enlaces/archivos/:id).
   ========================================================= */

app.get(
    "/api/archivos",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!usuarioSolicitante) {

                return res
                    .status(401)
                    .json({

                        ok: false,

                        mensaje:
                            "No fue posible identificar al usuario."

                    });

            }


            /*
             * El líder ve todos los archivos (igual que el
             * administrador), pero solo el administrador
             * puede borrar desde esta vista.
             */
            if (
                !["administrador", "lider"].includes(
                    usuarioSolicitante.rol
                )
            ) {

                return respuestaSinPermiso(res);

            }


            const [rows] =
                await db.execute(
                    `
                    SELECT
                        ea.id AS archivoId,
                        ea.nombre_original AS nombreArchivo,
                        ea.tipo_mime AS tipoMime,
                        ea.fecha_creacion AS fechaCreacion,
                        r.Titulo AS referenciaTitulo,
                        DATE_FORMAT(r.FechaInicio, '%Y-%m-%d') AS referenciaSubtitulo,
                        COALESCE(s.SubsidiaryName, u.departamento) AS departamentoNombre,
                        COALESCE(a.AreaName, u.area) AS areaNombre
                    FROM reunion_enlace_archivos ea
                    INNER JOIN reuniones r
                        ON r.ReunionId = ea.reunion_id
                    LEFT JOIN subsidiaries s
                        ON s.SubsidiaryId = r.DepartamentoId
                    LEFT JOIN areas a
                        ON a.AreaId = r.AreaId
                    LEFT JOIN usuarios u
                        ON u.id = r.UsuarioCreadorId
                    ORDER BY ea.fecha_creacion DESC
                    `
                );


            return res.json({

                ok: true,

                archivos:
                    rows

            });

        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER EL LISTADO DE ARCHIVOS:",
                error
            );

            return res
                .status(500)
                .json({

                    ok: false,

                    mensaje:
                        "No fue posible obtener el listado de archivos.",

                    error:
                        error.message

                });

        }

    }
);


/* =========================================================
   EVALUACIONES PERSONALIZADAS (CREADAS POR EL ADMINISTRADOR)
   ---------------------------------------------------------
   Independientes de los periodos y de las 5 evaluaciones
   fijas. Cada una tiene su propio estado (activa/cerrada) y
   fecha de cierre opcional. Las respuestas son anónimas:
   evaluacion_personalizada_respuestas no guarda usuario_id;
   evaluacion_personalizada_envios solo evita duplicados.
   ========================================================= */

const TIPOS_PREGUNTA_PERSONALIZADA = [
    "opcion_multiple",
    "casillas",
    "likert",
    "texto"
];

const DESTINATARIOS_PERSONALIZADA_VALIDOS = [
    "lider",
    "operador"
];

const MAX_PREGUNTAS_PERSONALIZADA = 50;
const MAX_OPCIONES_PERSONALIZADA = 12;
const MAX_LARGO_RESPUESTA_TEXTO = 2000;
const MAX_VALOR_RESPUESTA_PERSONALIZADA = 1000;
const MAX_LIMITE_RESPUESTAS_PERSONALIZADA = 100000;
const MAX_DESTINATARIOS_PERSONALIZADA = 5000;


function parsearJSONColumna(valor, respaldo) {

    if (valor === null || valor === undefined) {
        return respaldo;
    }

    if (typeof valor === "string") {

        try {
            return JSON.parse(valor);
        }
        catch {
            return respaldo;
        }

    }

    return valor;

}


/*
 * Valor (puntos) que el administrador asigna a una respuesta.
 * Vacío = 0. Devuelve null si no es un número válido.
 */
function normalizarValorRespuestaPersonalizada(valor) {

    if (valor === undefined || valor === null || valor === "") {
        return 0;
    }

    const numero =
        Number(valor);

    if (!Number.isFinite(numero) || Math.abs(numero) > MAX_VALOR_RESPUESTA_PERSONALIZADA) {
        return null;
    }

    return Math.round(numero * 100) / 100;

}


function preguntaConPuntajePersonalizada(pregunta) {

    return (
        pregunta.tipo === "opcion_multiple" ||
        pregunta.tipo === "casillas" ||
        pregunta.tipo === "likert"
    );

}


/*
 * Las preguntas Likert creadas antes de los valores
 * personalizados no traen valoresLikert: usan el puntaje fijo.
 */
function valoresLikertPersonalizada(pregunta) {

    return {
        ...PUNTAJE_LIKERT,
        ...(pregunta.valoresLikert || {})
    };

}


function valorOpcionPersonalizada(opcion) {

    return Number(opcion?.valor) || 0;

}


/*
 * Puntaje más alto que se puede obtener en una pregunta:
 * la mejor opción (opción múltiple / Likert) o la suma de las
 * opciones con valor positivo (casillas).
 */
function puntajeMaximoPreguntaPersonalizada(pregunta) {

    if (pregunta.tipo === "opcion_multiple") {

        return Math.max(0, ...pregunta.opciones.map(valorOpcionPersonalizada));

    }

    if (pregunta.tipo === "casillas") {

        return pregunta.opciones
            .map(valorOpcionPersonalizada)
            .filter((valor) => valor > 0)
            .reduce((suma, valor) => suma + valor, 0);

    }

    if (pregunta.tipo === "likert") {

        return Math.max(0, ...Object.values(valoresLikertPersonalizada(pregunta)));

    }

    return 0;

}


/*
 * Puntos obtenidos en una pregunta; null si no se contestó o
 * si el tipo de pregunta no lleva puntaje.
 */
function puntajeRespuestaPersonalizada(pregunta, valor) {

    if (!preguntaConPuntajePersonalizada(pregunta) || valor === undefined) {
        return null;
    }

    if (pregunta.tipo === "likert") {

        return valoresLikertPersonalizada(pregunta)[valor] ?? 0;

    }

    const valorDe = (opcionId) =>
        valorOpcionPersonalizada(pregunta.opciones.find((opcion) => opcion.id === opcionId));

    const puntos =
        (Array.isArray(valor) ? valor : [valor])
            .reduce((suma, opcionId) => suma + valorDe(opcionId), 0);

    return Math.round(puntos * 100) / 100;

}


function puntajeTotalPersonalizada(preguntas, respuestas) {

    const total =
        preguntas.reduce(
            (suma, pregunta) => suma + (puntajeRespuestaPersonalizada(pregunta, respuestas[pregunta.id]) || 0),
            0
        );

    return Math.round(total * 100) / 100;

}


/*
 * Una evaluación "usa puntaje" si alguna pregunta tiene al
 * menos un valor distinto de cero.
 */
function usaPuntajePersonalizada(preguntas) {

    return preguntas.some(
        (pregunta) =>
            (pregunta.tipo === "likert" && Object.values(valoresLikertPersonalizada(pregunta)).some(Boolean)) ||
            (preguntaConPuntajePersonalizada(pregunta) && pregunta.opciones.some((opcion) => valorOpcionPersonalizada(opcion) !== 0))
    );

}


/*
 * Normaliza y valida las preguntas que envía el editor. Los
 * ids de pregunta/opción los asigna el servidor, así que el
 * cliente no puede colisionar ni inventar ids.
 */
function validarPreguntasPersonalizadas(preguntas) {

    if (!Array.isArray(preguntas) || preguntas.length === 0) {
        return { error: "Agrega al menos una pregunta." };
    }

    if (preguntas.length > MAX_PREGUNTAS_PERSONALIZADA) {
        return { error: `Máximo ${MAX_PREGUNTAS_PERSONALIZADA} preguntas por evaluación.` };
    }

    const normalizadas = [];

    for (let indice = 0; indice < preguntas.length; indice++) {

        const pregunta = preguntas[indice];
        const numero = indice + 1;

        const texto = String(pregunta?.texto || "").trim();

        if (!texto) {
            return { error: `La pregunta ${numero} no tiene texto.` };
        }

        if (texto.length > 500) {
            return { error: `La pregunta ${numero} supera los 500 caracteres.` };
        }

        if (!TIPOS_PREGUNTA_PERSONALIZADA.includes(pregunta?.tipo)) {
            return { error: `La pregunta ${numero} tiene un tipo no válido.` };
        }

        const normalizada = {
            id: `p${numero}`,
            tipo: pregunta.tipo,
            texto,
            requerida: pregunta.requerida !== false,
            opciones: []
        };

        if (pregunta.tipo === "opcion_multiple" || pregunta.tipo === "casillas") {

            const opcionesRecibidas =
                (Array.isArray(pregunta.opciones) ? pregunta.opciones : [])
                    .map((opcion) => ({
                        texto: String(opcion?.texto ?? opcion ?? "").trim(),
                        valor: normalizarValorRespuestaPersonalizada(opcion?.valor)
                    }))
                    .filter((opcion) => opcion.texto);

            const textosOpciones =
                opcionesRecibidas.map((opcion) => opcion.texto);

            if (opcionesRecibidas.some((opcion) => opcion.valor === null)) {
                return { error: `Un valor de la pregunta ${numero} no es válido (debe ser un número entre -${MAX_VALOR_RESPUESTA_PERSONALIZADA} y ${MAX_VALOR_RESPUESTA_PERSONALIZADA}).` };
            }

            if (textosOpciones.length < 2) {
                return { error: `La pregunta ${numero} necesita al menos 2 opciones.` };
            }

            if (textosOpciones.length > MAX_OPCIONES_PERSONALIZADA) {
                return { error: `La pregunta ${numero} supera las ${MAX_OPCIONES_PERSONALIZADA} opciones.` };
            }

            if (textosOpciones.some((opcion) => opcion.length > 200)) {
                return { error: `Una opción de la pregunta ${numero} supera los 200 caracteres.` };
            }

            if (new Set(textosOpciones.map((opcion) => opcion.toLowerCase())).size !== textosOpciones.length) {
                return { error: `La pregunta ${numero} tiene opciones repetidas.` };
            }

            normalizada.opciones =
                opcionesRecibidas.map((opcion, posicion) => ({
                    id: `o${posicion + 1}`,
                    texto: opcion.texto,
                    valor: opcion.valor
                }));

        }
        else if (pregunta.tipo === "likert") {

            const valoresLikert = {};

            for (const nivel of VALORES_LIKERT_VALIDOS) {

                const valor =
                    pregunta.valoresLikert && pregunta.valoresLikert[nivel] !== undefined
                        ? normalizarValorRespuestaPersonalizada(pregunta.valoresLikert[nivel])
                        : PUNTAJE_LIKERT[nivel];

                if (valor === null) {
                    return { error: `Un valor de la escala de la pregunta ${numero} no es válido (debe ser un número entre -${MAX_VALOR_RESPUESTA_PERSONALIZADA} y ${MAX_VALOR_RESPUESTA_PERSONALIZADA}).` };
                }

                valoresLikert[nivel] = valor;

            }

            normalizada.valoresLikert = valoresLikert;

        }

        normalizadas.push(normalizada);

    }

    return { preguntas: normalizadas };

}


/*
 * Valida las respuestas contra la definición guardada de la
 * evaluación. Devuelve solo las respuestas contestadas, ya
 * saneadas.
 */
function validarRespuestasPersonalizadas(preguntas, respuestas) {

    if (!respuestas || typeof respuestas !== "object" || Array.isArray(respuestas)) {
        return { error: "Las respuestas son obligatorias." };
    }

    const limpias = {};

    for (const pregunta of preguntas) {

        const valor = respuestas[pregunta.id];

        let contestada = false;

        if (pregunta.tipo === "opcion_multiple") {

            if (valor !== undefined && valor !== null && valor !== "") {

                if (!pregunta.opciones.some((opcion) => opcion.id === valor)) {
                    return { error: `Respuesta no válida en "${pregunta.texto}".` };
                }

                limpias[pregunta.id] = valor;
                contestada = true;

            }

        }
        else if (pregunta.tipo === "casillas") {

            if (Array.isArray(valor) && valor.length > 0) {

                const unicos = [...new Set(valor)];

                if (unicos.some((id) => !pregunta.opciones.some((opcion) => opcion.id === id))) {
                    return { error: `Respuesta no válida en "${pregunta.texto}".` };
                }

                limpias[pregunta.id] = unicos;
                contestada = true;

            }

        }
        else if (pregunta.tipo === "likert") {

            if (valor !== undefined && valor !== null && valor !== "") {

                if (!VALORES_LIKERT_VALIDOS.includes(valor)) {
                    return { error: `Respuesta no válida en "${pregunta.texto}".` };
                }

                limpias[pregunta.id] = valor;
                contestada = true;

            }

        }
        else if (pregunta.tipo === "texto") {

            const texto = typeof valor === "string" ? valor.trim() : "";

            if (texto) {

                if (texto.length > MAX_LARGO_RESPUESTA_TEXTO) {
                    return { error: `La respuesta a "${pregunta.texto}" es demasiado larga.` };
                }

                limpias[pregunta.id] = texto;
                contestada = true;

            }

        }

        if (!contestada && pregunta.requerida) {
            return { error: `Falta responder: "${pregunta.texto}".` };
        }

    }

    return { respuestas: limpias };

}


/*
 * destinatarios se guarda como texto "lider,operador". Devuelve
 * un arreglo con los roles a los que se dirige la evaluación.
 */
function parsearDestinatariosPersonalizada(valor) {

    const roles =
        String(valor || "")
            .split(",")
            .map((rol) => rol.trim())
            .filter((rol) => DESTINATARIOS_PERSONALIZADA_VALIDOS.includes(rol));

    return roles.length ? roles : [...DESTINATARIOS_PERSONALIZADA_VALIDOS];

}


function evaluacionPersonalizadaFormatear(fila, extra = {}) {

    return {

        id: fila.id,
        titulo: fila.titulo,
        descripcion: fila.descripcion || "",
        preguntas: parsearJSONColumna(fila.preguntas_json, []),
        destinatarios: parsearDestinatariosPersonalizada(fila.destinatarios),
        activa: Number(fila.activa) === 1,
        vigente: Number(fila.vigente) === 1,
        fechaCierre: fila.fecha_cierre,
        limiteRespuestas:
            fila.limite_respuestas === null || fila.limite_respuestas === undefined
                ? null
                : Number(fila.limite_respuestas),
        creadoEn: fila.creado_en,
        ...extra

    };

}


const SQL_TOTAL_RESPUESTAS_PERSONALIZADA =
    "(SELECT COUNT(*) FROM evaluacion_personalizada_respuestas rt WHERE rt.evaluacion_id = e.id)";

/*
 * Vigente: activa, sin vencer y sin haber llegado al tope de
 * respuestas (si tiene uno).
 */
const SQL_VIGENTE_PERSONALIZADA =
    `(e.activa = 1 AND (e.fecha_cierre IS NULL OR e.fecha_cierre >= CURDATE()) AND (e.limite_respuestas IS NULL OR ${SQL_TOTAL_RESPUESTAS_PERSONALIZADA} < e.limite_respuestas))`;

/*
 * Evaluaciones creadas con destinatarios exactos tienen filas en
 * evaluacion_personalizada_destinatarios; las anteriores se
 * dirigen por rol (columna destinatarios).
 */
const SQL_TOTAL_DESTINATARIOS_PERSONALIZADA =
    "(SELECT COUNT(*) FROM evaluacion_personalizada_destinatarios dt WHERE dt.evaluacion_id = e.id)";

const SQL_ES_DESTINATARIO_PERSONALIZADA =
    "(SELECT COUNT(*) FROM evaluacion_personalizada_destinatarios du WHERE du.evaluacion_id = e.id AND du.usuario_id = ?)";


/*
 * fila debe traer total_destinatarios y es_destinatario (ver
 * SQL_TOTAL_DESTINATARIOS_PERSONALIZADA / SQL_ES_DESTINATARIO_PERSONALIZADA).
 */
function esDestinatarioPersonalizada(fila, usuario) {

    if (Number(fila.total_destinatarios) > 0) {
        return Number(fila.es_destinatario) > 0;
    }

    return parsearDestinatariosPersonalizada(fila.destinatarios).includes(usuario.rol);

}


function puedeVerResultadosPersonalizadas(usuario) {

    return esAdmin(usuario);

}


/* =========================================================
   LISTAR
   ---------------------------------------------------------
   Administrador: todas, con conteo de respuestas.
   Resto: solo las vigentes, con "yaRespondido".
   ========================================================= */

app.get(
    "/api/evaluaciones/personalizadas",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!usuarioSolicitante) {

                return res
                    .status(401)
                    .json({
                        ok: false,
                        mensaje: "No fue posible identificar al usuario."
                    });

            }

            const [filas] =
                await db.execute(
                    `
                    SELECT
                        e.id, e.titulo, e.descripcion, e.preguntas_json, e.destinatarios,
                        e.activa, e.fecha_cierre, e.limite_respuestas, e.creado_en,
                        ${SQL_VIGENTE_PERSONALIZADA} AS vigente,
                        ${SQL_TOTAL_RESPUESTAS_PERSONALIZADA} AS total_respuestas,
                        ${SQL_TOTAL_DESTINATARIOS_PERSONALIZADA} AS total_destinatarios,
                        ${SQL_ES_DESTINATARIO_PERSONALIZADA} AS es_destinatario,
                        (
                            SELECT COUNT(*)
                            FROM evaluacion_personalizada_envios v
                            WHERE v.evaluacion_id = e.id AND v.usuario_id = ?
                        ) AS ya_respondido
                    FROM evaluacion_personalizada e
                    ORDER BY e.creado_en DESC
                    `,
                    [
                        usuarioSolicitante.id,
                        usuarioSolicitante.id
                    ]
                );

            const administrador =
                esAdmin(usuarioSolicitante);

            const evaluaciones =
                filas
                    .filter(
                        (fila) =>
                            administrador ||
                            (
                                Number(fila.vigente) === 1 &&
                                esDestinatarioPersonalizada(fila, usuarioSolicitante)
                            )
                    )
                    .map((fila) =>
                        evaluacionPersonalizadaFormatear(
                            fila,
                            {
                                totalRespuestas: Number(fila.total_respuestas),
                                totalDestinatarios: Number(fila.total_destinatarios),
                                limiteAlcanzado:
                                    fila.limite_respuestas !== null &&
                                    Number(fila.total_respuestas) >= Number(fila.limite_respuestas),
                                yaRespondido: Number(fila.ya_respondido) > 0
                            }
                        )
                    );

            return res.json({
                ok: true,
                evaluaciones,
                puedeVerResultados: puedeVerResultadosPersonalizadas(usuarioSolicitante),
                puedeAdministrar: administrador
            });

        }
        catch (error) {

            console.error(
                "ERROR AL LISTAR EVALUACIONES PERSONALIZADAS:",
                error
            );

            return res
                .status(500)
                .json({
                    ok: false,
                    mensaje: "No fue posible obtener las evaluaciones personalizadas.",
                    error: error.message
                });

        }

    }
);


/* =========================================================
   CREAR (SOLO ADMINISTRADOR)
   ========================================================= */

app.post(
    "/api/evaluaciones/personalizadas",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!esAdmin(usuarioSolicitante)) {
                return respuestaSinPermiso(res);
            }

            const titulo =
                String(req.body.titulo || "").trim();

            const descripcion =
                String(req.body.descripcion || "").trim();

            const fechaCierre =
                req.body.fechaCierre || null;

            if (!titulo) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: "El título de la evaluación es obligatorio."
                    });

            }

            if (titulo.length > 200 || descripcion.length > 2000) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: "El título (máx. 200) o la descripción (máx. 2000) son demasiado largos."
                    });

            }

            if (fechaCierre && !/^\d{4}-\d{2}-\d{2}$/.test(fechaCierre)) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: "La fecha de cierre no es válida."
                    });

            }

            let limiteRespuestas = null;

            if (req.body.limiteRespuestas !== undefined && req.body.limiteRespuestas !== null && req.body.limiteRespuestas !== "") {

                limiteRespuestas =
                    Number(req.body.limiteRespuestas);

                if (
                    !Number.isInteger(limiteRespuestas) ||
                    limiteRespuestas < 1 ||
                    limiteRespuestas > MAX_LIMITE_RESPUESTAS_PERSONALIZADA
                ) {

                    return res
                        .status(400)
                        .json({
                            ok: false,
                            mensaje: `El límite de respuestas debe ser un número entero entre 1 y ${MAX_LIMITE_RESPUESTAS_PERSONALIZADA}.`
                        });

                }

            }

            /*
             * Destinatarios exactos: ids de usuarios activos con rol
             * líder u operador (los administradores no responden).
             */
            const usuariosSolicitados =
                Array.isArray(req.body.usuarios)
                    ? [...new Set(req.body.usuarios.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
                    : [];

            if (usuariosSolicitados.length === 0) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: "Selecciona al menos un usuario al que se enviará la evaluación."
                    });

            }

            if (usuariosSolicitados.length > MAX_DESTINATARIOS_PERSONALIZADA) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: `Máximo ${MAX_DESTINATARIOS_PERSONALIZADA} destinatarios por evaluación.`
                    });

            }

            const [usuariosDestino] =
                await db.query(
                    `
                    SELECT id, rol
                    FROM usuarios
                    WHERE id IN (?)
                        AND activo = 1
                        AND rol IN (?)
                    `,
                    [
                        usuariosSolicitados,
                        DESTINATARIOS_PERSONALIZADA_VALIDOS
                    ]
                );

            if (usuariosDestino.length !== usuariosSolicitados.length) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: "Algunos usuarios seleccionados ya no están activos o no pueden responder evaluaciones. Actualiza la lista e inténtalo de nuevo."
                    });

            }

            /* roles presentes entre los destinatarios (informativo) */
            const destinatarios =
                DESTINATARIOS_PERSONALIZADA_VALIDOS.filter(
                    (rol) => usuariosDestino.some((usuario) => usuario.rol === rol)
                );

            const validacion =
                validarPreguntasPersonalizadas(req.body.preguntas);

            if (validacion.error) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: validacion.error
                    });

            }

let evaluacionId;

const connection =
    await db.getConnection();

try {

    await connection.beginTransaction();

    const [resultado] =
        await connection.execute(
            `
            INSERT INTO evaluacion_personalizada
                (
                    titulo,
                    descripcion,
                    preguntas_json,
                    destinatarios,
                    activa,
                    fecha_cierre,
                    limite_respuestas,
                    creado_por
                )
            VALUES (?, ?, ?, ?, 1, ?, ?, ?)
            `,
            [
                titulo,
                descripcion || null,
                JSON.stringify(validacion.preguntas),
                destinatarios.join(","),
                fechaCierre,
                limiteRespuestas,
                usuarioSolicitante.id
            ]
        );

    evaluacionId =
        resultado.insertId;

    await connection.query(
        `
        INSERT INTO evaluacion_personalizada_destinatarios
            (evaluacion_id, usuario_id)
        VALUES ?
        `,
        [
            usuariosSolicitados.map((usuarioId) => [evaluacionId, usuarioId])
        ]
    );

    await connection.commit();

}
catch (errorTransaccion) {

    await connection.rollback();

    throw errorTransaccion;

}
finally {

    connection.release();

}


/*
 * =====================================================
 * ENVIAR NOTIFICACIONES
 * =====================================================
 *
 * Si el correo falla, NO eliminamos la evaluación.
 * La evaluación ya fue creada correctamente.
 *
 * El error se registra en consola.
 */

try {

    await enviarNotificacionNuevaEvaluacion(
        evaluacionId
    );

}
catch (errorCorreo) {

    console.error(
        "ERROR ENVIANDO NOTIFICACIONES DE LA EVALUACIÓN:",
        errorCorreo
    );

}


return res.json({

    ok: true,

    mensaje:
        "Evaluación creada correctamente.",

    evaluacionId

});

        }
        catch (error) {

            console.error(
                "ERROR AL CREAR EVALUACIÓN PERSONALIZADA:",
                error
            );

            return res
                .status(500)
                .json({
                    ok: false,
                    mensaje: "No fue posible crear la evaluación.",
                    error: error.message
                });

        }

    }
);


/* =========================================================
   ACTIVAR / CERRAR (SOLO ADMINISTRADOR)
   ========================================================= */

app.patch(
    "/api/evaluaciones/personalizadas/:id",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!esAdmin(usuarioSolicitante)) {
                return respuestaSinPermiso(res);
            }

            const id =
                Number(req.params.id);

            if (!id || typeof req.body.activa !== "boolean") {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: "Datos no válidos."
                    });

            }

            const [resultado] =
                await db.execute(
                    `
                    UPDATE evaluacion_personalizada
                    SET activa = ?
                    WHERE id = ?
                    `,
                    [
                        req.body.activa ? 1 : 0,
                        id
                    ]
                );

            if (resultado.affectedRows === 0) {

                return res
                    .status(404)
                    .json({
                        ok: false,
                        mensaje: "La evaluación no existe."
                    });

            }

            return res.json({
                ok: true,
                mensaje: req.body.activa ? "Evaluación activada." : "Evaluación cerrada."
            });

        }
        catch (error) {

            console.error(
                "ERROR AL ACTUALIZAR EVALUACIÓN PERSONALIZADA:",
                error
            );

            return res
                .status(500)
                .json({
                    ok: false,
                    mensaje: "No fue posible actualizar la evaluación.",
                    error: error.message
                });

        }

    }
);


/* =========================================================
   ELIMINAR (SOLO ADMINISTRADOR)
   ---------------------------------------------------------
   Las respuestas y envíos se borran en cascada (FK).
   ========================================================= */

app.delete(
    "/api/evaluaciones/personalizadas/:id",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!esAdmin(usuarioSolicitante)) {
                return respuestaSinPermiso(res);
            }

            const id =
                Number(req.params.id);

            if (!id) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: "ID de evaluación no válido."
                    });

            }

            const [resultado] =
                await db.execute(
                    `DELETE FROM evaluacion_personalizada WHERE id = ?`,
                    [
                        id
                    ]
                );

            if (resultado.affectedRows === 0) {

                return res
                    .status(404)
                    .json({
                        ok: false,
                        mensaje: "La evaluación no existe."
                    });

            }

            return res.json({
                ok: true,
                mensaje: "Evaluación eliminada."
            });

        }
        catch (error) {

            console.error(
                "ERROR AL ELIMINAR EVALUACIÓN PERSONALIZADA:",
                error
            );

            return res
                .status(500)
                .json({
                    ok: false,
                    mensaje: "No fue posible eliminar la evaluación.",
                    error: error.message
                });

        }

    }
);


/* =========================================================
   RESPONDER (ANÓNIMO, UNA VEZ POR USUARIO)
   ========================================================= */

app.post(
    "/api/evaluaciones/personalizadas/:id/respuestas",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!usuarioSolicitante) {

                return res
                    .status(401)
                    .json({
                        ok: false,
                        mensaje: "No fue posible identificar al usuario."
                    });

            }

            /*
             * Igual que en las evaluaciones fijas, los
             * administradores solo consultan resultados.
             */
            if (esAdmin(usuarioSolicitante)) {
                return respuestaSinPermiso(res);
            }

            const id =
                Number(req.params.id);

            const [filas] =
                await db.execute(
                    `
                    SELECT
                        e.id, e.titulo, e.preguntas_json, e.destinatarios,
                        ${SQL_VIGENTE_PERSONALIZADA} AS vigente,
                        ${SQL_TOTAL_DESTINATARIOS_PERSONALIZADA} AS total_destinatarios,
                        ${SQL_ES_DESTINATARIO_PERSONALIZADA} AS es_destinatario
                    FROM evaluacion_personalizada e
                    WHERE e.id = ?
                    LIMIT 1
                    `,
                    [
                        usuarioSolicitante.id,
                        id
                    ]
                );

            if (filas.length === 0) {

                return res
                    .status(404)
                    .json({
                        ok: false,
                        mensaje: "La evaluación no existe."
                    });

            }

            if (Number(filas[0].vigente) !== 1) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: "Esta evaluación ya no está disponible."
                    });

            }

            if (!esDestinatarioPersonalizada(filas[0], usuarioSolicitante)) {
                return respuestaSinPermiso(res);
            }

            const validacion =
                validarRespuestasPersonalizadas(
                    parsearJSONColumna(filas[0].preguntas_json, []),
                    req.body.respuestas
                );

            if (validacion.error) {

                return res
                    .status(400)
                    .json({
                        ok: false,
                        mensaje: validacion.error
                    });

            }

            const connection =
                await db.getConnection();

            try {

                await connection.beginTransaction();

                /*
                 * Bloquea la fila de la evaluación para que dos
                 * respuestas simultáneas no rebasen el límite.
                 */
                const [[bloqueada]] =
                    await connection.execute(
                        `
                        SELECT limite_respuestas
                        FROM evaluacion_personalizada
                        WHERE id = ?
                        FOR UPDATE
                        `,
                        [
                            id
                        ]
                    );

                if (bloqueada.limite_respuestas !== null) {

                    const [[{ total }]] =
                        await connection.execute(
                            `
                            SELECT COUNT(*) AS total
                            FROM evaluacion_personalizada_respuestas
                            WHERE evaluacion_id = ?
                            `,
                            [
                                id
                            ]
                        );

                    if (Number(total) >= Number(bloqueada.limite_respuestas)) {

                        await connection.rollback();

                        return res
                            .status(400)
                            .json({
                                ok: false,
                                mensaje: "Esta evaluación ya alcanzó el límite de respuestas."
                            });

                    }

                }

                await connection.execute(
                    `
                    INSERT INTO evaluacion_personalizada_envios
                        (evaluacion_id, usuario_id)
                    VALUES (?, ?)
                    `,
                    [
                        id,
                        usuarioSolicitante.id
                    ]
                );

                await connection.execute(
                    `
                    INSERT INTO evaluacion_personalizada_respuestas
                        (evaluacion_id, area_evaluador, departamento_evaluador, respuestas_json)
                    VALUES (?, ?, ?, ?)
                    `,
                    [
                        id,
                        usuarioSolicitante.area || null,
                        usuarioSolicitante.departamento || null,
                        JSON.stringify(validacion.respuestas)
                    ]
                );

                await connection.commit();

            }
            catch (errorTransaccion) {

                await connection.rollback();

                if (errorTransaccion.code === "ER_DUP_ENTRY") {

                    return res
                        .status(409)
                        .json({
                            ok: false,
                            mensaje: "Ya respondiste esta evaluación."
                        });

                }

                throw errorTransaccion;

            }
            finally {

                connection.release();

            }

            return res.json({
                ok: true,
                mensaje: "Evaluación registrada correctamente."
            });

        }
        catch (error) {

            console.error(
                "ERROR AL GUARDAR RESPUESTAS PERSONALIZADAS:",
                error
            );

            return res
                .status(500)
                .json({
                    ok: false,
                    mensaje: "No fue posible registrar la evaluación.",
                    error: error.message
                });

        }

    }
);


/* =========================================================
   RESULTADOS Y EXPORTACIÓN (SOLO ADMINISTRADORES)
   ========================================================= */

async function cargarRespuestasPersonalizadas(evaluacionId, departamento, area) {

    const condiciones = ["evaluacion_id = ?"];
    const parametros = [evaluacionId];

    if (departamento && departamento !== "todos") {
        condiciones.push("departamento_evaluador = ?");
        parametros.push(departamento);
    }

    if (area && area !== "todas") {
        condiciones.push("area_evaluador = ?");
        parametros.push(area);
    }

    const [filas] =
        await db.execute(
            `
            SELECT area_evaluador, departamento_evaluador, respuestas_json, creado_en
            FROM evaluacion_personalizada_respuestas
            WHERE ${condiciones.join(" AND ")}
            ORDER BY creado_en ASC
            `,
            parametros
        );

    return filas.map((fila) => ({
        area: fila.area_evaluador,
        departamento: fila.departamento_evaluador,
        creadoEn: fila.creado_en,
        respuestas: parsearJSONColumna(fila.respuestas_json, {})
    }));

}


app.get(
    "/api/evaluaciones/personalizadas/:id/resultados",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!puedeVerResultadosPersonalizadas(usuarioSolicitante)) {
                return respuestaSinPermiso(res);
            }

            const id =
                Number(req.params.id);

            const [filas] =
                await db.execute(
                    `
                    SELECT
                        e.id, e.titulo, e.descripcion, e.preguntas_json, e.destinatarios,
                        e.activa, e.fecha_cierre, e.limite_respuestas, e.creado_en,
                        ${SQL_VIGENTE_PERSONALIZADA} AS vigente,
                        ${SQL_TOTAL_DESTINATARIOS_PERSONALIZADA} AS total_destinatarios
                    FROM evaluacion_personalizada e
                    WHERE e.id = ?
                    LIMIT 1
                    `,
                    [
                        id
                    ]
                );

            if (filas.length === 0) {

                return res
                    .status(404)
                    .json({
                        ok: false,
                        mensaje: "La evaluación no existe."
                    });

            }

            const evaluacion =
                evaluacionPersonalizadaFormatear(filas[0]);

            const conDestinatariosExactos =
                Number(filas[0].total_destinatarios) > 0;

            const todas =
                await cargarRespuestasPersonalizadas(id, null, null);

            const filtradas =
                await cargarRespuestasPersonalizadas(
                    id,
                    req.query.departamento,
                    req.query.area
                );

            /*
             * Participación: solo cuentan los usuarios activos a los
             * que se envió la evaluación (destinatarios exactos o,
             * en evaluaciones anteriores, los de sus roles).
             */
            const [[{ elegibles }]] =
                conDestinatariosExactos
                    ? await db.execute(
                        `
                        SELECT COUNT(*) AS elegibles
                        FROM evaluacion_personalizada_destinatarios d
                        INNER JOIN usuarios u ON u.id = d.usuario_id
                        WHERE d.evaluacion_id = ? AND u.activo = 1
                        `,
                        [
                            id
                        ]
                    )
                    : await db.execute(
                        `
                        SELECT COUNT(*) AS elegibles
                        FROM usuarios
                        WHERE activo = 1 AND FIND_IN_SET(rol, ?) > 0
                        `,
                        [
                            evaluacion.destinatarios.join(",")
                        ]
                    );

            const preguntas =
                evaluacion.preguntas.map(
                    (pregunta) => {

                        const contestadas =
                            filtradas.filter(
                                (fila) => fila.respuestas[pregunta.id] !== undefined
                            );

                        const base = {
                            id: pregunta.id,
                            tipo: pregunta.tipo,
                            texto: pregunta.texto,
                            totalRespuestas: contestadas.length
                        };

                        /*
                         * Promedio de puntos obtenidos en la pregunta
                         * (solo entre quienes la contestaron).
                         */
                        if (preguntaConPuntajePersonalizada(pregunta)) {

                            const sumaPuntos =
                                contestadas.reduce(
                                    (suma, fila) => suma + puntajeRespuestaPersonalizada(pregunta, fila.respuestas[pregunta.id]),
                                    0
                                );

                            base.puntajeMaximo =
                                puntajeMaximoPreguntaPersonalizada(pregunta);

                            base.promedio =
                                contestadas.length
                                    ? Math.round((sumaPuntos / contestadas.length) * 100) / 100
                                    : null;

                        }

                        if (pregunta.tipo === "opcion_multiple" || pregunta.tipo === "casillas") {

                            const conteo = {};

                            contestadas.forEach(
                                (fila) => {

                                    const valor = fila.respuestas[pregunta.id];

                                    (Array.isArray(valor) ? valor : [valor]).forEach(
                                        (opcionId) => {
                                            conteo[opcionId] = (conteo[opcionId] || 0) + 1;
                                        }
                                    );

                                }
                            );

                            base.opciones =
                                pregunta.opciones.map((opcion) => ({
                                    id: opcion.id,
                                    texto: opcion.texto,
                                    valor: valorOpcionPersonalizada(opcion),
                                    cantidad: conteo[opcion.id] || 0
                                }));

                        }
                        else if (pregunta.tipo === "likert") {

                            const distribucion = {};

                            VALORES_LIKERT_VALIDOS.forEach((valor) => { distribucion[valor] = 0; });

                            contestadas.forEach(
                                (fila) => {

                                    distribucion[fila.respuestas[pregunta.id]] += 1;

                                }
                            );

                            base.distribucion = distribucion;

                            base.valoresLikert =
                                valoresLikertPersonalizada(pregunta);

                        }
                        else {

                            base.comentarios =
                                contestadas
                                    .map((fila) => fila.respuestas[pregunta.id])
                                    .slice(-200)
                                    .reverse();

                        }

                        return base;

                    }
                );

            /*
             * Puntaje total por respuesta enviada (suma de los
             * valores de las opciones elegidas).
             */
            let puntaje = null;

            if (usaPuntajePersonalizada(evaluacion.preguntas)) {

                const totales =
                    filtradas.map((fila) => puntajeTotalPersonalizada(evaluacion.preguntas, fila.respuestas));

                const redondear = (numero) =>
                    Math.round(numero * 100) / 100;

                puntaje = {
                    maximoPosible:
                        redondear(
                            evaluacion.preguntas.reduce(
                                (suma, pregunta) => suma + puntajeMaximoPreguntaPersonalizada(pregunta),
                                0
                            )
                        ),
                    promedio:
                        totales.length
                            ? redondear(totales.reduce((a, b) => a + b, 0) / totales.length)
                            : null,
                    minimo: totales.length ? Math.min(...totales) : null,
                    maximo: totales.length ? Math.max(...totales) : null
                };

            }

            return res.json({

                ok: true,

                evaluacion: {
                    id: evaluacion.id,
                    titulo: evaluacion.titulo,
                    descripcion: evaluacion.descripcion,
                    activa: evaluacion.activa,
                    vigente: evaluacion.vigente,
                    fechaCierre: evaluacion.fechaCierre,
                    limiteRespuestas: evaluacion.limiteRespuestas,
                    destinatarios: evaluacion.destinatarios
                },

                total: filtradas.length,

                totalGeneral: todas.length,

                elegibles: Number(elegibles),

                puntaje,

                filtros: {
                    departamentos: [...new Set(todas.map((fila) => fila.departamento).filter(Boolean))].sort(),
                    areas: [...new Set(todas.map((fila) => fila.area).filter(Boolean))].sort()
                },

                preguntas

            });

        }
        catch (error) {

            console.error(
                "ERROR AL OBTENER RESULTADOS PERSONALIZADOS:",
                error
            );

            return res
                .status(500)
                .json({
                    ok: false,
                    mensaje: "No fue posible obtener los resultados.",
                    error: error.message
                });

        }

    }
);


app.get(
    "/api/evaluaciones/personalizadas/:id/exportar",
    async (req, res) => {

        try {

            const usuarioSolicitante =
                await obtenerUsuarioSolicitante(req);

            if (!puedeVerResultadosPersonalizadas(usuarioSolicitante)) {
                return respuestaSinPermiso(res);
            }

            const id =
                Number(req.params.id);

            const [filas] =
                await db.execute(
                    `
                    SELECT id, titulo, preguntas_json
                    FROM evaluacion_personalizada
                    WHERE id = ?
                    LIMIT 1
                    `,
                    [
                        id
                    ]
                );

            if (filas.length === 0) {

                return res
                    .status(404)
                    .json({
                        ok: false,
                        mensaje: "La evaluación no existe."
                    });

            }

            const preguntas =
                parsearJSONColumna(filas[0].preguntas_json, []);

            const respuestas =
                await cargarRespuestasPersonalizadas(
                    id,
                    req.query.departamento,
                    req.query.area
                );

            const usaPuntaje =
                usaPuntajePersonalizada(preguntas);

            return res.json({
                ok: true,
                titulo: filas[0].titulo,
                preguntas,
                usaPuntaje,
                respuestas:
                    respuestas.map((fila) => ({
                        ...fila,
                        puntaje: usaPuntaje ? puntajeTotalPersonalizada(preguntas, fila.respuestas) : null
                    }))
            });

        }
        catch (error) {

            console.error(
                "ERROR AL EXPORTAR EVALUACIÓN PERSONALIZADA:",
                error
            );

            return res
                .status(500)
                .json({
                    ok: false,
                    mensaje: "No fue posible exportar las respuestas.",
                    error: error.message
                });

        }

    }
);

// =========================================================
// FRONTEND
// =========================================================

app.use(
    express.static(
        path.join(__dirname, "../..")
    )
);


/* =========================================================
   RUTA NO ENCONTRADA
   ========================================================= */

app.use(
    (req, res) => {

        res
            .status(404)
            .json({

                ok: false,

                mensaje:
                    "Ruta API no encontrada.",

                ruta:
                    req.originalUrl,

                metodo:
                    req.method

            });

    }
);


/* =========================================================
   INICIAR SERVIDOR
   ========================================================= */

/* =========================================================
   ERRORES DE SUBIDA DE ARCHIVOS
   ---------------------------------------------------------
   Multer (archivo demasiado grande, formato rechazado por
   fileFilter) pasa el error a Express, que por defecto
   responde con una página HTML y el frontend no puede leer
   el mensaje. Aquí se convierte al formato { ok, mensaje }.
   Debe registrarse después de todas las rutas.
   ========================================================= */

app.use(
    (error, req, res, next) => {

        if (res.headersSent) {

            return next(error);

        }


        console.error(
            "ERROR EN LA PETICIÓN:",
            error
        );


        if (error instanceof multer.MulterError) {

            return res
                .status(400)
                .json({

                    ok: false,

                    mensaje:
                        error.code === "LIMIT_FILE_SIZE"
                            ? "El archivo es demasiado grande."
                            : "No fue posible procesar el archivo subido."

                });

        }


        /*
         * Los rechazos de formato de los fileFilter llegan
         * como Error normal con un mensaje ya pensado para
         * el usuario.
         */

        return res
            .status(400)
            .json({

                ok: false,

                mensaje:
                    error.message ||
                    "No fue posible procesar la petición."

            });

    }
);

/* =========================================================
   RECORDATORIOS DIARIOS DE COMPROMISOS
   ---------------------------------------------------------
   Ejecuta el envío todos los días a las 08:00 AM
   utilizando la hora local del servidor.
   ========================================================= */

function programarRecordatoriosCompromisos() {

    const ahora =
        new Date();


    const siguiente =
        new Date(
            ahora
        );


    siguiente.setHours(
        8,
        0,
        0,
        0
    );


    /*
     * Si ya pasaron las 08:00 de hoy,
     * programamos para mañana.
     */

    if (
        siguiente <= ahora
    ) {

        siguiente.setDate(
            siguiente.getDate() + 1
        );

    }


    const milisegundos =
        siguiente.getTime() -
        ahora.getTime();


    console.log(
        "=========================================="
    );

    console.log(
        "RECORDATORIO DE COMPROMISOS PROGRAMADO"
    );

    console.log(
        `Próximo envío: ${siguiente.toLocaleString("es-MX")}`
    );

    console.log(
        "=========================================="
    );


    setTimeout(
        async () => {

            try {

                await enviarRecordatoriosCompromisos();

            }
            catch (error) {

                console.error(
                    "ERROR EN EL ENVÍO PROGRAMADO DE COMPROMISOS:",
                    error
                );

            }

            try {

    await enviarRecordatoriosEvaluaciones();

}
catch (error) {

    console.error(
        "ERROR EN RECORDATORIOS DE EVALUACIONES:",
        error
    );

}


            /*
             * Programar nuevamente para el siguiente día.
             */

            programarRecordatoriosCompromisos();

        },

        milisegundos

    );

}


app.listen(
    PORT,
    "0.0.0.0",
    () => {

        console.log(
            "===================================="
        );

        console.log(
            " FLOW - SERVIDOR"
        );

        console.log(
            "===================================="
        );

        console.log(
            `Servidor escuchando en el puerto ${PORT}`
        );

        console.log(
            `API local: http://localhost:${PORT}/api`
        );

        console.log(
            `API red: http://10.10.15.153:${PORT}/api`
        );

        console.log(
            "===================================="
        );

                /*
         * Iniciar programación de recordatorios.
         */

        programarRecordatoriosCompromisos();

    }
);
