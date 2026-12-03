require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const { Expo } = require('expo-server-sdk');

const app = express();
app.use(cors());
app.use(express.json());

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false
  },
  // Si la BD está caída, responder rápido en vez de colgar el request 60 s.
  connectionTimeoutMillis: 5000
});

const expo = new Expo();

// Permite distinguir "servidor caído" de "base de datos caída" desde fuera.
app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, db: 'connected' });
  } catch (error) {
    console.error('Health check DB error:', error.message);
    res.status(503).json({ ok: false, db: 'error', detail: error.message });
  }
});

app.post('/api/registro', async (req, res) => {
  try {
    const { nombre, email, password } = req.body;
    const userExists = await pool.query('SELECT * FROM usuarios WHERE email = $1', [email]);
    
    if (userExists.rows.length > 0) {
      return res.status(400).json({ error: 'El correo ya está registrado.' });
    }

    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash(password, salt);

    const newUser = await pool.query(
      'INSERT INTO usuarios (nombre, email, password_hash) VALUES ($1, $2, $3) RETURNING id, nombre, email',
      [nombre, email, password_hash]
    );

    res.json({ mensaje: 'Usuario registrado', usuario: newUser.rows[0] });
  } catch (error) {
    console.error(error.message);
    res.status(500).json({ error: 'Error al registrar.' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await pool.query('SELECT * FROM usuarios WHERE email = $1', [email]);
    
    if (user.rows.length === 0) {
      return res.status(400).json({ error: 'Usuario no encontrado.' });
    }

    const validPassword = await bcrypt.compare(password, user.rows[0].password_hash);
    if (!validPassword) {
      return res.status(400).json({ error: 'Contraseña incorrecta.' });
    }

    res.json({ mensaje: 'Login exitoso', usuario: { id: user.rows[0].id, email: user.rows[0].email, nombre: user.rows[0].nombre } });
  } catch (error) {
    console.error(error.message);
    res.status(500).json({ error: 'Error al iniciar sesión.' });
  }
});

// MODIFICADO: Ahora extrae latitud y longitud para el Dashboard
app.get('/api/alertas/:codigo_serie', async (req, res) => {
  try {
    const { codigo_serie } = req.params;
    const query = `
      SELECT a.id, a.tipo_alerta, a.mensaje, a.latitud, a.longitud, a.fecha_creacion 
      FROM alertas a
      JOIN bastones b ON a.baston_id = b.id
      WHERE b.codigo_serie = $1
      ORDER BY a.fecha_creacion DESC;
    `;
    const result = await pool.query(query, [codigo_serie]);
    res.json(result.rows);
  } catch (error) {
    console.error(error.message);
    res.status(500).json({ error: 'Hubo un problema al obtener las alertas' });
  }
});

app.post('/api/vincular', async (req, res) => {
  try {
    const { codigo_serie, email_usuario, parentesco } = req.body;

    // Buscar al usuario
    const userQuery = await pool.query('SELECT id FROM usuarios WHERE email = $1', [email_usuario]);
    if (userQuery.rows.length === 0) return res.status(404).json({ error: 'Usuario no encontrado.' });
    const usuario_id = userQuery.rows[0].id;

    // Buscar el bastón
    const bastonQuery = await pool.query('SELECT id FROM bastones WHERE codigo_serie = $1', [codigo_serie]);
    if (bastonQuery.rows.length === 0) return res.status(404).json({ error: 'Bastón no encontrado.' });
    const baston_id = bastonQuery.rows[0].id;

    // Crear el vínculo en la red familiar
    await pool.query(
      'INSERT INTO red_familiar (usuario_id, baston_id, parentesco) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [usuario_id, baston_id, parentesco || 'Familiar']
    );

    res.json({ mensaje: 'Vínculo familiar creado con éxito' });
  } catch (error) {
    console.error(error.message);
    res.status(500).json({ error: 'Error al crear el vínculo familiar' });
  }
});

app.post('/api/guardar-token', async (req, res) => {
  try {
    const { email_usuario, push_token } = req.body;
    await pool.query('UPDATE usuarios SET push_token = $1 WHERE email = $2', [push_token, email_usuario]);
    res.json({ mensaje: 'Token guardado correctamente' });
  } catch (error) {
    console.error(error.message);
    res.status(500).json({ error: 'Error al guardar el token' });
  }
});

app.get('/api/red-familiar/:codigo_serie', async (req, res) => {
  try {
    const { codigo_serie } = req.params;

    // 1. Obtener el ID del bastón
    const bastonQuery = await pool.query('SELECT id FROM bastones WHERE codigo_serie = $1', [codigo_serie]);
    if (bastonQuery.rows.length === 0) {
      return res.status(404).json({ error: 'Bastón no encontrado.' });
    }
    const baston_id = bastonQuery.rows[0].id;

    // 2. Obtener los datos de los familiares vinculados
    const redQuery = await pool.query(
      `SELECT u.nombre, u.email, rf.parentesco, rf.fecha_vinculacion 
       FROM red_familiar rf
       JOIN usuarios u ON rf.usuario_id = u.id
       WHERE rf.baston_id = $1
       ORDER BY rf.fecha_vinculacion ASC`,
      [baston_id]
    );

    res.json(redQuery.rows);
  } catch (error) {
    console.error(error.message);
    res.status(500).json({ error: 'Error al obtener la red familiar.' });
  }
});

app.get('/api/mis-bastones/:email', async (req, res) => {
  try {
    const { email } = req.params;

    const query = `
      SELECT b.codigo_serie, rf.parentesco, rf.fecha_vinculacion 
      FROM red_familiar rf
      JOIN usuarios u ON rf.usuario_id = u.id
      JOIN bastones b ON rf.baston_id = b.id
      WHERE u.email = $1
      ORDER BY rf.fecha_vinculacion DESC
    `;
    
    const result = await pool.query(query, [email]);
    res.json(result.rows);
  } catch (error) {
    console.error(error.message);
    res.status(500).json({ error: 'Error al obtener tus dispositivos vinculados.' });
  }
});

app.delete('/api/desvincular', async (req, res) => {
  try {
    const { codigo_serie, email_usuario } = req.body;

    const userQuery = await pool.query('SELECT id FROM usuarios WHERE email = $1', [email_usuario]);
    if (userQuery.rows.length === 0) return res.status(404).json({ error: 'Usuario no encontrado.' });
    const usuario_id = userQuery.rows[0].id;

    const bastonQuery = await pool.query('SELECT id FROM bastones WHERE codigo_serie = $1', [codigo_serie]);
    if (bastonQuery.rows.length === 0) return res.status(404).json({ error: 'Bastón no encontrado.' });
    const baston_id = bastonQuery.rows[0].id;

    await pool.query(
      'DELETE FROM red_familiar WHERE usuario_id = $1 AND baston_id = $2',
      [usuario_id, baston_id]
    );

    res.json({ mensaje: 'Bastón desvinculado con éxito.' });
  } catch (error) {
    console.error(error.message);
    res.status(500).json({ error: 'Error interno al desvincular.' });
  }
});

// =========================================================================
// MODIFICADO: ENDPOINT FUSIONADO CON SOPORTE COMPLETO PARA GPS Y TIPO DE ALERTA
// =========================================================================
app.post('/api/alerta', async (req, res) => {
  try {
    // Extraemos todos los datos que manda locationService
    const { codigo_serie, tipo_alerta, mensaje, latitud, longitud } = req.body;

    if (!codigo_serie) {
      return res.status(400).json({ error: 'Falta el código de serie.' });
    }

    console.log('\n--- 🚨 NUEVA ALERTA DE EMERGENCIA ---');
    console.log(`Bastón: ${codigo_serie}`);
    console.log(`Tipo: ${tipo_alerta}`);
    console.log(`Mensaje: ${mensaje}`);
    console.log(`GPS: Lat ${latitud || 'N/A'}, Lng ${longitud || 'N/A'}`);
    console.log('-------------------------------------\n');

    // 1. Encontrar el bastón en la BD
    const bastonRes = await pool.query('SELECT id FROM bastones WHERE codigo_serie = $1', [codigo_serie]);
    if (bastonRes.rows.length === 0) return res.status(404).json({ error: 'Bastón no registrado' });
    const baston_id = bastonRes.rows[0].id;

    // 2. Insertar la alerta con sus coordenadas en Supabase
    await pool.query(
      'INSERT INTO alertas (baston_id, tipo_alerta, mensaje, latitud, longitud) VALUES ($1, $2, $3, $4, $5)',
      [baston_id, tipo_alerta || 'General', mensaje || 'Alerta enviada', latitud, longitud]
    );

    // 3. Encontrar a TODOS los miembros de la red familiar
    const miembrosQuery = await pool.query(
      `SELECT u.push_token 
       FROM red_familiar rf
       JOIN usuarios u ON rf.usuario_id = u.id
       WHERE rf.baston_id = $1`, 
      [baston_id]
    );

    // 4. Armar los tickets de notificaciones para Expo
    const tickets = [];
    miembrosQuery.rows.forEach(miembro => {
      if (miembro.push_token && Expo.isExpoPushToken(miembro.push_token)) {
        tickets.push({
          to: miembro.push_token,
          sound: 'default',
          title: `¡Alerta VisiGuide: ${tipo_alerta}!`,
          body: mensaje || `El usuario necesita ayuda. Toca para ver su ubicación en el mapa.`,
          data: { tipo: tipo_alerta, lat: latitud, lng: longitud }
        });
      }
    });

    // 5. Enviar la notificación a los celulares
    if (tickets.length > 0) {
      await expo.sendPushNotificationsAsync(tickets);
    }

    res.status(200).json({ mensaje: `Alerta procesada. Notificaciones enviadas a ${tickets.length} familiares.` });
  } catch (error) {
    console.error('Error al procesar la alerta:', error);
    res.status(500).json({ error: 'Error interno del servidor.' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Servidor VisiGuide corriendo en el puerto ${PORT}`);
});